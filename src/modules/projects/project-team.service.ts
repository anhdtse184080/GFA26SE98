import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
  RequestValidationError,
} from '../../common/errors/index.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ApartmentsService } from '../apartments/apartments.service.js';
import { UsersService } from '../users/users.service.js';
import type { ProjectMember } from './entities/project-member.entity.js';
import type { Project } from './entities/project.entity.js';
import type { RoomAssignment } from './entities/room-assignment.entity.js';
import type { User } from '../users/entities/user.entity.js';
import { ProjectMembersRepository } from './project-members.repository.js';
import { ProjectsService } from './projects.service.js';

/** Số designer tối đa trả về khi Lead tìm người để mời. */
const MAX_INVITABLE_DESIGNERS = 20;

export interface RoomAssignmentInput {
  roomId: string;
  /** `null` = bỏ giao. */
  designerId: string | null;
}

/**
 * Đội thiết kế của dự án (DB_CONTEXT v9): Lead mời / xóa Member và giao phòng. Tách khỏi `ProjectsService` vì service đó
 * vượt ~600 dòng; quyền xem và vai của actor vẫn ở `ProjectsService`.
 */
@Injectable()
export class ProjectTeamService {
  constructor(
    private readonly members: ProjectMembersRepository,
    private readonly projects: ProjectsService,
    private readonly apartments: ApartmentsService,
    private readonly users: UsersService,
    private readonly uow: UnitOfWork,
  ) {}

  /** Danh sách Member của dự án (Lead nằm ở `projects.designer_id`). @throws NotFoundError `PROJECT_NOT_FOUND` */
  async listMembers(id: string, actor: AuthUser): Promise<ProjectMember[]> {
    await this.projects.getAccessibleProject(id, actor);
    return this.members.findMembers(id);
  }

  /** Phòng đã giao, kèm tên phòng và người phụ trách. @throws NotFoundError `PROJECT_NOT_FOUND` */
  async listRoomAssignments(
    id: string,
    actor: AuthUser,
  ): Promise<RoomAssignment[]> {
    await this.projects.getAccessibleProject(id, actor);
    return this.members.findAssignments(id);
  }

  /**
   * Designer ACTIVE chưa thuộc đội thiết kế, để Lead chọn người mời; tìm theo tên hoặc email, sắp theo tên, tối đa 20.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `PROJECT_CLOSED`
   */
  async listInvitableDesigners(
    id: string,
    actor: AuthUser,
    keyword?: string,
  ): Promise<User[]> {
    const project = await this.projects.getLedProject(id, actor);
    project.assertNotClosed();
    const members = await this.members.findMembers(id);
    const { items } = await this.users.listDesigners({
      page: 1,
      limit: MAX_INVITABLE_DESIGNERS,
      keyword,
      excludeIds: [actor.id, ...members.map((m) => m.designerId)],
    });
    return items;
  }

  /**
   * Lead mời designer khác vào dự án (Member). Designer phải ACTIVE, không cần `is_available`.
   * @throws NotFoundError `PROJECT_NOT_FOUND` | `DESIGNER_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `USER_NOT_ACTIVE` | `PROJECT_CLOSED`
   * @throws ConflictError `PROJECT_MEMBER_EXISTS`
   */
  async addMember(
    id: string,
    actor: AuthUser,
    designerId: string,
  ): Promise<ProjectMember> {
    const project = await this.getLedOpenProject(id, actor);
    const designer = await this.users.getActiveDesigner(designerId);
    const added =
      project.designerId === designer.id
        ? null
        : await this.members.addMember({
            projectId: id,
            designerId: designer.id,
            addedById: actor.id,
          });
    if (!added) {
      throw new ConflictError(
        'PROJECT_MEMBER_EXISTS',
        'Designer đã thuộc đội thiết kế của dự án',
        { projectId: id, designerId },
      );
    }
    const members = await this.members.findMembers(id);
    return members.find((m) => m.id === added.id) ?? added;
  }

  /**
   * Lead xóa Member, kèm phân công phòng và nháp chưa gộp của người đó.
   * @throws NotFoundError `PROJECT_NOT_FOUND` | `PROJECT_MEMBER_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `PROJECT_CLOSED`
   */
  async removeMember(
    id: string,
    actor: AuthUser,
    designerId: string,
  ): Promise<void> {
    await this.getLedOpenProject(id, actor);
    await this.uow.run(async () => {
      if (!(await this.members.removeMember(id, designerId))) {
        throw new NotFoundError(
          'PROJECT_MEMBER_NOT_FOUND',
          'Designer không phải Member của dự án',
          { projectId: id, designerId },
        );
      }
      await this.projects.removeDesignerWork(id, designerId);
    });
  }

  /**
   * Lead giao phòng: `designerId` null = bỏ giao; phòng không liệt kê giữ nguyên. Phòng đổi người thì nháp của phòng bị xóa,
   * trừ khi giao cho chính Lead: nháp chuyển sang Lead và về DRAFT.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws RequestValidationError một phòng xuất hiện hai lần
   * @throws BusinessRuleError `PROJECT_CLOSED` | `ROOM_NOT_IN_APARTMENT` | `DESIGNER_NOT_IN_PROJECT`
   */
  async updateRoomAssignments(
    id: string,
    actor: AuthUser,
    items: readonly RoomAssignmentInput[],
  ): Promise<RoomAssignment[]> {
    const project = await this.getLedOpenProject(id, actor);
    if (new Set(items.map((i) => i.roomId)).size !== items.length) {
      throw new RequestValidationError([
        { field: 'assignments', errors: ['Mỗi phòng chỉ xuất hiện một lần'] },
      ]);
    }
    const { rooms = [] } = await this.apartments.getWithRooms(
      project.apartmentId,
    );
    const team = new Set([
      project.designerId,
      ...(await this.members.findMembers(id)).map((m) => m.designerId),
    ]);
    for (const { roomId, designerId } of items) {
      if (!rooms.some((r) => r.id === roomId)) {
        throw new BusinessRuleError(
          'ROOM_NOT_IN_APARTMENT',
          'Phòng không thuộc căn nhà của dự án',
          { roomId },
        );
      }
      if (designerId !== null && !team.has(designerId)) {
        throw new BusinessRuleError(
          'DESIGNER_NOT_IN_PROJECT',
          'Chỉ giao phòng cho Lead hoặc Member của dự án',
          { designerId },
        );
      }
    }
    await this.uow.run(async () => {
      const current = await this.members.findAssignments(id);
      for (const { roomId, designerId } of items) {
        const assigned = current.find((a) => a.roomId === roomId);
        if ((assigned?.designerId ?? null) === designerId) continue;
        if (designerId !== null && designerId === project.designerId) {
          await this.members.transferDraftsOfRoomToLead(id, roomId, designerId);
        } else {
          await this.members.removeDraftsOfRoom(id, roomId);
        }
        if (designerId === null) {
          await this.members.removeAssignment(id, roomId);
        } else if (assigned) {
          assigned.designerId = designerId;
          assigned.assignedById = actor.id;
          await this.members.saveAssignment(assigned);
        } else {
          await this.members.addAssignment({
            projectId: id,
            roomId,
            designerId,
            assignedById: actor.id,
          });
        }
      }
    });
    return this.members.findAssignments(id);
  }

  /** Dự án actor là Lead, chưa kết thúc. */
  private async getLedOpenProject(
    id: string,
    actor: AuthUser,
  ): Promise<Project> {
    const project = await this.projects.getAccessibleProject(id, actor);
    this.projects.assertProjectLead(project, actor);
    project.assertNotClosed();
    return project;
  }
}
