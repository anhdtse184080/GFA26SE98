import { Inject, Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RequestValidationError,
} from '../../common/errors/index.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ApartmentsService } from '../apartments/apartments.service.js';
import type { Room } from '../apartments/entities/room.entity.js';
import { UsersService } from '../users/users.service.js';
import type { ProjectMember } from './entities/project-member.entity.js';
import type { Project } from './entities/project.entity.js';
import type { RoomAssignment } from './entities/room-assignment.entity.js';
import type { User } from '../users/entities/user.entity.js';
import { ProjectMembersRepository } from './project-members.repository.js';
import { ProjectNotificationsService } from './project-notifications.service.js';
import { ProjectsService } from './projects.service.js';

/** Số designer tối đa trả về khi Staff tìm người để thêm vào đội. */
const MAX_INVITABLE_DESIGNERS = 20;

export interface RoomAssignmentInput {
  roomId: string;
  /** `null` = bỏ giao. */
  designerId: string | null;
}

export interface TeamInput {
  leadId: string;
  memberIds: readonly string[];
}

export interface TeamPerson {
  user: User;
  /** Chỉ Member có; Lead = `null`. */
  addedAt: Date | null;
  rooms: Room[];
}

export interface ProjectTeam {
  lead: TeamPerson | null;
  members: TeamPerson[];
}

export interface ReassignedRoom {
  room: Room;
  /** Người rời đội đang giữ phòng. */
  fromDesignerId: string;
  toDesignerId: string;
}

/** Nháp của một phòng đổi chủ khi Lead giao lại phòng. */
export interface MovedRoomDrafts {
  roomId: string;
  /** Chủ cũ của nháp. */
  fromDesignerId: string;
  /** Người nhận phòng (Member mới), hoặc Lead khi bỏ giao / Lead nhận lại phòng. */
  toDesignerId: string;
  count: number;
}

export interface RoomAssignmentsUpdateResult {
  assignments: RoomAssignment[];
  movedDrafts: MovedRoomDrafts[];
}

export interface TeamUpdateResult {
  team: ProjectTeam;
  /** Phòng của người rời đội, trả về Lead. */
  reassignedRooms: ReassignedRoom[];
}

/**
 * Đội thiết kế của dự án: Staff phụ trách / Admin lập đội (1 Lead + 0..n Member), Lead giao phòng. Tách khỏi
 * `ProjectsService` vì service đó vượt ~600 dòng; quyền xem và vai của actor vẫn ở `ProjectsService`.
 *
 * Người rời đội (bị bỏ hoặc Lead cũ không giữ lại làm Member): phòng đang giao chuyển cho Lead, nháp chưa gộp chuyển chủ
 * sang Lead và về DRAFT (không xóa). Lead mới vốn là Member giữ nguyên phòng đã giao.
 */
@Injectable()
export class ProjectTeamService {
  constructor(
    private readonly members: ProjectMembersRepository,
    private readonly projects: ProjectsService,
    private readonly apartments: ApartmentsService,
    private readonly users: UsersService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly notifications: ProjectNotificationsService,
  ) {}

  // ---------- Đọc ----------

  /** Danh sách Member của dự án (Lead nằm ở `projects.designer_id`). @throws NotFoundError `PROJECT_NOT_FOUND` */
  async listMembers(id: string, actor: AuthUser): Promise<ProjectMember[]> {
    await this.projects.getAccessibleProject(id, actor);
    return this.members.findMembers(id);
  }

  /** Lead, Member và phòng mỗi người đang giữ. @throws NotFoundError `PROJECT_NOT_FOUND` */
  async getTeam(id: string, actor: AuthUser): Promise<ProjectTeam> {
    const project = await this.projects.getAccessibleProject(id, actor);
    return this.loadTeam(project);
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
   * Designer ACTIVE chưa thuộc đội, để Staff chọn người thêm vào; tìm theo tên hoặc email, sắp theo tên, tối đa 20.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `TEAM_MANAGED_BY_STAFF` | `NOT_PROJECT_STAFF`
   */
  async listInvitableDesigners(
    id: string,
    actor: AuthUser,
    keyword?: string,
  ): Promise<User[]> {
    const project = await this.getManagedProject(id, actor);
    const members = await this.members.findMembers(id);
    const { items } = await this.users.listDesigners({
      page: 1,
      limit: MAX_INVITABLE_DESIGNERS,
      keyword,
      excludeIds: [
        ...(project.designerId ? [project.designerId] : []),
        ...members.map((m) => m.designerId),
      ],
    });
    return items;
  }

  // ---------- Staff / Admin lập đội ----------

  /**
   * Thay cả đội trong một transaction. Lead mới phải ACTIVE + `is_available`; Member mới phải ACTIVE.
   * @throws NotFoundError `PROJECT_NOT_FOUND` | `DESIGNER_NOT_FOUND`
   * @throws ForbiddenError `TEAM_MANAGED_BY_STAFF` | `NOT_PROJECT_STAFF`
   * @throws RequestValidationError Member trùng, hoặc Lead nằm trong `memberIds`
   * @throws BusinessRuleError `INVALID_PROJECT_STATUS` | `USER_NOT_ACTIVE` | `DESIGNER_NOT_AVAILABLE`
   */
  async replaceTeam(
    id: string,
    actor: AuthUser,
    input: TeamInput,
  ): Promise<TeamUpdateResult> {
    const project = await this.getManagedProject(id, actor);
    project.assertTeamEditable();
    if (new Set(input.memberIds).size !== input.memberIds.length) {
      throw new RequestValidationError([
        { field: 'memberIds', errors: ['Mỗi Member chỉ xuất hiện một lần'] },
      ]);
    }
    if (input.memberIds.includes(input.leadId)) {
      throw new RequestValidationError([
        {
          field: 'memberIds',
          errors: ['Một người không thể vừa là Lead vừa là Member'],
        },
      ]);
    }
    return this.applyTeam(project, actor, input);
  }

  /**
   * Giao (hoặc đổi) Lead, giữ các Member hiện có; Lead cũ thành Member. Màn giao một designer cũ dùng route này.
   * @throws như `replaceTeam`
   */
  async assignLead(
    id: string,
    actor: AuthUser,
    designerId: string,
  ): Promise<Project> {
    const project = await this.getManagedProject(id, actor);
    project.assertTeamEditable();
    const memberIds = (await this.members.findMembers(id))
      .map((m) => m.designerId)
      .filter((m) => m !== designerId);
    if (project.designerId && project.designerId !== designerId) {
      memberIds.push(project.designerId);
    }
    await this.applyTeam(project, actor, { leadId: designerId, memberIds });
    return this.projects.getProjectOrThrow(id);
  }

  /**
   * Staff thêm một Member; dự án phải có Lead trước.
   * @throws NotFoundError `PROJECT_NOT_FOUND` | `DESIGNER_NOT_FOUND`
   * @throws ForbiddenError `TEAM_MANAGED_BY_STAFF` | `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `INVALID_PROJECT_STATUS` | `DESIGNER_NOT_ASSIGNED` | `USER_NOT_ACTIVE`
   * @throws ConflictError `PROJECT_MEMBER_EXISTS`
   */
  async addMember(
    id: string,
    actor: AuthUser,
    designerId: string,
  ): Promise<ProjectMember> {
    const project = await this.getManagedProject(id, actor);
    project.assertTeamEditable();
    const leadId = this.requireLead(project);
    const memberIds = (await this.members.findMembers(id)).map(
      (m) => m.designerId,
    );
    if (leadId === designerId || memberIds.includes(designerId)) {
      throw new ConflictError(
        'PROJECT_MEMBER_EXISTS',
        'Designer đã thuộc đội thiết kế của dự án',
        { projectId: id, designerId },
      );
    }
    await this.applyTeam(project, actor, {
      leadId,
      memberIds: [...memberIds, designerId],
    });
    const added = (await this.members.findMembers(id)).find(
      (m) => m.designerId === designerId,
    );
    if (!added) throw new Error('Member vừa thêm không còn trong đội');
    return added;
  }

  /**
   * Staff bỏ một Member: phòng của người đó trả về Lead, nháp chưa gộp chuyển sang Lead (về DRAFT).
   * @throws NotFoundError `PROJECT_NOT_FOUND` | `PROJECT_MEMBER_NOT_FOUND`
   * @throws ForbiddenError `TEAM_MANAGED_BY_STAFF` | `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `INVALID_PROJECT_STATUS` | `LEAD_REPLACEMENT_REQUIRED`
   */
  async removeMember(
    id: string,
    actor: AuthUser,
    designerId: string,
  ): Promise<void> {
    const project = await this.getManagedProject(id, actor);
    project.assertTeamEditable();
    if (project.designerId === designerId) {
      throw new BusinessRuleError(
        'LEAD_REPLACEMENT_REQUIRED',
        'Không bỏ được Lead khi chưa chọn Lead mới (dùng PUT /projects/:id/team)',
        { projectId: id, designerId },
      );
    }
    const memberIds = (await this.members.findMembers(id)).map(
      (m) => m.designerId,
    );
    if (!memberIds.includes(designerId)) {
      throw new NotFoundError(
        'PROJECT_MEMBER_NOT_FOUND',
        'Designer không phải Member của dự án',
        { projectId: id, designerId },
      );
    }
    await this.applyTeam(project, actor, {
      leadId: this.requireLead(project),
      memberIds: memberIds.filter((m) => m !== designerId),
    });
  }

  // ---------- Lead giao phòng ----------

  /**
   * Lead giao phòng: `designerId` null = bỏ giao (phòng về Lead phụ trách); phòng không liệt kê giữ nguyên. Không xóa
   * nháp nào: phòng giao về chính Lead hoặc bỏ giao → nháp của phòng chuyển sang Lead (về DRAFT, như `applyTeam` khi một
   * người rời đội); phòng giao cho một Member → nháp chuyển sang Member đó (về DRAFT), người nhận sửa tiếp từ thay đổi
   * của người trước. Trả kèm `movedDrafts` (số nháp đổi chủ theo phòng, chủ cũ, người nhận).
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws RequestValidationError một phòng xuất hiện hai lần
   * @throws BusinessRuleError `PROJECT_CLOSED` | `ROOM_NOT_IN_APARTMENT` | `DESIGNER_NOT_IN_PROJECT`
   */
  async updateRoomAssignments(
    id: string,
    actor: AuthUser,
    items: readonly RoomAssignmentInput[],
  ): Promise<RoomAssignmentsUpdateResult> {
    const project = await this.projects.getAccessibleProject(id, actor);
    this.projects.assertProjectLead(project, actor);
    project.assertNotClosed();
    if (new Set(items.map((i) => i.roomId)).size !== items.length) {
      throw new RequestValidationError([
        { field: 'assignments', errors: ['Mỗi phòng chỉ xuất hiện một lần'] },
      ]);
    }
    const { rooms = [] } = await this.apartments.getWithRooms(
      project.requireApartmentId(),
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
    const movedDrafts: MovedRoomDrafts[] = [];
    await this.uow.run(async () => {
      const current = await this.members.findAssignments(id);
      for (const { roomId, designerId } of items) {
        const assigned = current.find((a) => a.roomId === roomId);
        if ((assigned?.designerId ?? null) === designerId) continue;
        // Giao về Lead ("Take over") hoặc bỏ giao ("Unassigned": phòng do Lead phụ trách): nháp chuyển sang Lead; giao
        // cho Member: nháp chuyển sang Member đó. Đều về DRAFT, không xóa.
        const target = designerId ?? project.designerId;
        if (target) {
          const moved = await this.members.transferDraftsOfRoom(
            id,
            roomId,
            target,
          );
          for (const { fromDesignerId, count } of moved) {
            movedDrafts.push({
              roomId,
              fromDesignerId,
              toDesignerId: target,
              count,
            });
          }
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
    return {
      assignments: await this.members.findAssignments(id),
      movedDrafts,
    };
  }

  // ---------- Private ----------

  /**
   * Ghi đội mới (đầu vào đã kiểm trùng). Người rời đội: phòng → Lead, nháp → Lead (DRAFT). Lead mới vốn là Member giữ
   * phòng và nháp của mình. Chỉ kiểm tài khoản của người mới vào đội (dữ liệu cũ vẫn chạy).
   */
  private async applyTeam(
    project: Project,
    actor: AuthUser,
    { leadId, memberIds }: TeamInput,
  ): Promise<TeamUpdateResult> {
    const previousLead = project.designerId;
    const currentMembers = new Set(
      (await this.members.findMembers(project.id)).map((m) => m.designerId),
    );
    if (leadId !== previousLead) {
      await this.users.getAssignableDesigner(leadId);
    }
    const addedMembers = memberIds.filter(
      (m) => !currentMembers.has(m) && m !== previousLead,
    );
    for (const designerId of addedMembers) {
      await this.users.getActiveDesigner(designerId);
    }
    const newTeam = new Set([leadId, ...memberIds]);
    const leaving = [
      ...(previousLead ? [previousLead] : []),
      ...currentMembers,
    ].filter((d) => !newTeam.has(d));

    const reassignedRooms = await this.uow.run(async () => {
      if (leadId !== previousLead) {
        project.assignDesigner(leadId, this.clock.now());
        await this.projects.saveLead(project);
      }
      for (const designerId of currentMembers) {
        if (!memberIds.includes(designerId)) {
          await this.members.removeMember(project.id, designerId);
        }
      }
      for (const designerId of memberIds) {
        if (currentMembers.has(designerId)) continue;
        const added = await this.members.addMember({
          projectId: project.id,
          designerId,
          addedById: actor.id,
        });
        if (!added) {
          throw new ConflictError(
            'PROJECT_MEMBER_EXISTS',
            'Designer đã thuộc đội thiết kế của dự án',
            { projectId: project.id, designerId },
          );
        }
      }
      const moved: ReassignedRoom[] = [];
      for (const designerId of leaving) {
        const rows = await this.members.reassignRoomsOfDesigner(
          project.id,
          designerId,
          leadId,
          actor.id,
        );
        await this.members.transferDraftsOfDesigner(
          project.id,
          designerId,
          leadId,
        );
        for (const row of rows) {
          if (row.room) {
            moved.push({
              room: row.room,
              fromDesignerId: designerId,
              toDesignerId: leadId,
            });
          }
        }
      }
      return moved;
    });
    if (leadId !== previousLead) {
      await this.notifications.notifyLead(project, {
        headline: 'Bạn được giao làm Lead designer',
        next: 'Vui lòng đăng nhập hệ thống, mở dự án để xem thông tin và bước tiếp theo.',
      });
    }
    const fresh = await this.projects.getProjectOrThrow(project.id);
    return { team: await this.loadTeam(fresh), reassignedRooms };
  }

  /** `project` phải được tải kèm `designer.user`. */
  private async loadTeam(project: Project): Promise<ProjectTeam> {
    const [members, assignments] = await Promise.all([
      this.members.findMembers(project.id),
      this.members.findAssignments(project.id),
    ]);
    const roomsOf = (designerId: string): Room[] =>
      assignments.flatMap((a) =>
        a.designerId === designerId && a.room ? [a.room] : [],
      );
    const leadUser = project.designer?.user;
    return {
      lead:
        project.designerId && leadUser
          ? {
              user: leadUser,
              addedAt: null,
              rooms: roomsOf(project.designerId),
            }
          : null,
      members: members.flatMap((m) =>
        m.designer?.user
          ? [
              {
                user: m.designer.user,
                addedAt: m.createdAt,
                rooms: roomsOf(m.designerId),
              },
            ]
          : [],
      ),
    };
  }

  /**
   * Staff phụ trách / Admin. Designer (kể cả Lead) → 403 `TEAM_MANAGED_BY_STAFF`.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `TEAM_MANAGED_BY_STAFF` | `NOT_PROJECT_STAFF`
   */
  private async getManagedProject(
    id: string,
    actor: AuthUser,
  ): Promise<Project> {
    if (actor.role === 'DESIGNER') {
      throw new ForbiddenError(
        'TEAM_MANAGED_BY_STAFF',
        'Đội thiết kế do Staff phụ trách dự án lập; Lead không thêm hay bỏ Member',
        { projectId: id },
      );
    }
    return this.projects.getManagedProject(id, actor);
  }

  /** @throws BusinessRuleError `DESIGNER_NOT_ASSIGNED` */
  private requireLead(project: Project): string {
    if (!project.designerId) {
      throw new BusinessRuleError(
        'DESIGNER_NOT_ASSIGNED',
        'Dự án chưa có Lead, hãy chọn Lead trước',
        { projectId: project.id },
      );
    }
    return project.designerId;
  }
}
