import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { isUniqueViolation } from '../../database/postgres/unique-violation.js';
import { TransactionContext } from '../../database/transaction-context.js';
import { ProjectMember } from './entities/project-member.entity.js';
import { RoomAssignment } from './entities/room-assignment.entity.js';

export type NewProjectMember = Pick<
  ProjectMember,
  'projectId' | 'designerId' | 'addedById'
>;
export type NewRoomAssignment = Pick<
  RoomAssignment,
  'projectId' | 'roomId' | 'designerId' | 'assignedById'
>;

/** `project_members` + `room_assignments`. */
@Injectable()
export class ProjectMembersRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get members() {
    return this.tx.manager.getRepository(ProjectMember);
  }

  private get assignments() {
    return this.tx.manager.getRepository(RoomAssignment);
  }

  isMember(projectId: string, designerId: string): Promise<boolean> {
    return this.members.existsBy({ projectId, designerId });
  }

  /** Kèm tên designer, người vào trước đứng trước. */
  findMembers(projectId: string): Promise<ProjectMember[]> {
    return this.members.find({
      where: { projectId },
      relations: { designer: { user: true } },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  /** Các dự án (trong `projectIds`) mà designer là Member. */
  async findMemberProjectIds(
    designerId: string,
    projectIds: readonly string[],
  ): Promise<Set<string>> {
    if (!projectIds.length) return new Set();
    const rows = await this.members.find({
      where: { designerId, projectId: In([...projectIds]) },
    });
    return new Set(rows.map((r) => r.projectId));
  }

  /** Đã là Member (`uq_project_members_project_id_designer_id`) → `null`. */
  async addMember(member: NewProjectMember): Promise<ProjectMember | null> {
    try {
      return await this.members.save(this.members.create(member));
    } catch (error) {
      if (
        isUniqueViolation(error, 'uq_project_members_project_id_designer_id')
      ) {
        return null;
      }
      throw error;
    }
  }

  /** @returns có dòng nào bị xóa không. */
  async removeMember(projectId: string, designerId: string): Promise<boolean> {
    const result = await this.members.delete({ projectId, designerId });
    return (result.affected ?? 0) > 0;
  }

  /** Kèm phòng và tên designer. */
  findAssignments(projectId: string): Promise<RoomAssignment[]> {
    return this.assignments.find({
      where: { projectId },
      relations: { room: true, designer: { user: true } },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  async findAssignedRoomIds(
    projectId: string,
    designerId: string,
  ): Promise<string[]> {
    const rows = await this.assignments.find({
      where: { projectId, designerId },
    });
    return rows.map((r) => r.roomId);
  }

  /** Phòng designer được giao trong các dự án `projectIds`, kèm thông tin phòng. */
  findAssignmentsOfDesigner(
    designerId: string,
    projectIds: readonly string[],
  ): Promise<RoomAssignment[]> {
    if (!projectIds.length) return Promise.resolve([]);
    return this.assignments.find({
      where: { designerId, projectId: In([...projectIds]) },
      relations: { room: true },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  addAssignment(assignment: NewRoomAssignment): Promise<RoomAssignment> {
    return this.assignments.save(this.assignments.create(assignment));
  }

  /** Bỏ quan hệ đã tải để `designer_id` lấy theo cột. */
  saveAssignment(assignment: RoomAssignment): Promise<RoomAssignment> {
    return this.assignments.save(
      Object.assign(new RoomAssignment(), assignment, {
        designer: undefined,
        room: undefined,
      }),
    );
  }

  async removeAssignment(projectId: string, roomId: string): Promise<void> {
    await this.assignments.delete({ projectId, roomId });
  }

  /**
   * Chuyển mọi phòng đang giao cho `fromDesignerId` sang `toDesignerId`.
   * @returns các phân công đã chuyển (kèm phòng), `designerId` vẫn là người cũ.
   */
  async reassignRoomsOfDesigner(
    projectId: string,
    fromDesignerId: string,
    toDesignerId: string,
    assignedById: string,
  ): Promise<RoomAssignment[]> {
    const rows = await this.assignments.find({
      where: { projectId, designerId: fromDesignerId },
      relations: { room: true },
      order: { createdAt: 'ASC', id: 'ASC' },
    });
    if (rows.length) {
      await this.assignments.update(
        { projectId, designerId: fromDesignerId },
        { designerId: toDesignerId, assignedById },
      );
    }
    return rows;
  }

  /**
   * Chuyển nháp chưa gộp của designer rời đội sang Lead và về DRAFT, để Lead xem lại trước khi gộp. Ghi bảng
   * `room_edit_drafts` theo tên bảng (không import entity) vì module designs phụ thuộc projects, không được phụ thuộc ngược.
   */
  async transferDraftsOfDesigner(
    projectId: string,
    fromDesignerId: string,
    leadId: string,
  ): Promise<void> {
    await this.tx.manager.query(
      `UPDATE room_edit_drafts
       SET designer_id = $3, status = 'DRAFT', updated_at = now()
       WHERE designer_id = $2
         AND design_version_id IN (SELECT id FROM design_versions WHERE project_id = $1)`,
      [projectId, fromDesignerId, leadId],
    );
  }

  /**
   * Chuyển mọi nháp của phòng (mọi version của dự án) sang `toDesignerId` và về DRAFT (ghi theo tên bảng, xem
   * `transferDraftsOfDesigner`). Trả số nháp đã đổi chủ theo chủ cũ; nháp vốn của `toDesignerId` vẫn về DRAFT nhưng
   * không tính.
   */
  async transferDraftsOfRoom(
    projectId: string,
    roomId: string,
    toDesignerId: string,
  ): Promise<{ fromDesignerId: string; count: number }[]> {
    const rows: { from_designer_id: string; count: number }[] =
      await this.tx.manager.query(
        `WITH moved AS (
           UPDATE room_edit_drafts d
           SET designer_id = $3, status = 'DRAFT', updated_at = now()
           FROM room_edit_drafts o
           WHERE o.id = d.id
             AND d.room_id = $2
             AND d.design_version_id IN (SELECT id FROM design_versions WHERE project_id = $1)
           RETURNING o.designer_id AS from_designer_id
         )
         SELECT from_designer_id, count(*)::int AS count
         FROM moved
         WHERE from_designer_id <> $3
         GROUP BY from_designer_id`,
        [projectId, roomId, toDesignerId],
      );
    return rows.map((r) => ({
      fromDesignerId: r.from_designer_id,
      count: Number(r.count),
    }));
  }
}
