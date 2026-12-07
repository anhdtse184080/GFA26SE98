import type { Paginated } from '../../../common/pagination/paginated.js';
import { ApartmentWithRoomsResponseDto } from '../../apartments/dto/apartments.response.dto.js';
import type { User } from '../../users/entities/user.entity.js';
import type { ProjectMember } from '../entities/project-member.entity.js';
import type { Project, ProjectStatus } from '../entities/project.entity.js';
import type { RoomAssignment } from '../entities/room-assignment.entity.js';
import type {
  ProjectTeam,
  RoomAssignmentsUpdateResult,
  TeamPerson,
  TeamUpdateResult,
} from '../project-team.service.js';
import type {
  ProjectDetail,
  ProjectListItem,
  ProjectRole,
} from '../projects.service.js';

export class ProjectPersonDto {
  id: string;
  fullName: string;
  email: string;
}

export class ProjectDesignerDto {
  /** `user_id` của designer */
  id: string;
  fullName: string;
}

export class ProjectApartmentSummaryDto {
  id: string;
  buildingName: string;
  address: string;
  tower: string | null;
  unitNo: string;
}

export class ProjectStyleRefDto {
  id: string;
  code: string;
  name: string;
}

export class ProjectResponseDto {
  id: string;
  code: string;
  title: string;
  description: string | null;
  householdSize: number | null;
  status: ProjectStatus;
  /** VND, dạng string 2 chữ số thập phân (vd "150000000.00") */
  budgetMin: string;
  budgetMax: string;
  /** Dung sai vượt ngân sách (%), vd "10.00" */
  budgetTolerancePercent: string;
  aiGenerationLimit: number;
  aiGenerationUsed: number;
  /** `user_id` của designer được giao; null = chưa giao */
  designerId: string | null;
  designerAssignedAt: Date | null;
  /** Designer được giao; null = chưa giao */
  designer: ProjectDesignerDto | null;
  preferredStyle: ProjectStyleRefDto | null;
  customer: ProjectPersonDto;
  staff: ProjectPersonDto;
  /** null = chưa có căn hộ (customer chưa xác nhận kết quả khảo sát hiện trạng) */
  apartment: ProjectApartmentSummaryDto | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;

  /** `project` phải được tải kèm `apartment` (nếu có), `customer`, `staff`, `preferredStyle`, `designer.user`. */
  static from(project: Project): ProjectResponseDto {
    const { apartment, customer, staff } = project;
    if (!customer || !staff) {
      throw new Error('Project must be loaded with customer and staff');
    }
    if (project.apartmentId && !apartment) {
      throw new Error('Project must be loaded with apartment');
    }
    const style = project.preferredStyle;
    return Object.assign(new ProjectResponseDto(), {
      id: project.id,
      code: project.code,
      title: project.title,
      description: project.description,
      householdSize: project.householdSize,
      status: project.status,
      budgetMin: project.budgetMin,
      budgetMax: project.budgetMax,
      budgetTolerancePercent: project.budgetTolerancePercent,
      aiGenerationLimit: project.aiGenerationLimit,
      aiGenerationUsed: project.aiGenerationUsed,
      designerId: project.designerId,
      designerAssignedAt: project.designerAssignedAt,
      designer: project.designer?.user
        ? {
            id: project.designer.user.id,
            fullName: project.designer.user.fullName,
          }
        : null,
      preferredStyle: style
        ? { id: style.id, code: style.code, name: style.name }
        : null,
      customer: {
        id: customer.id,
        fullName: customer.fullName,
        email: customer.email,
      },
      staff: { id: staff.id, fullName: staff.fullName, email: staff.email },
      apartment: apartment
        ? {
            id: apartment.id,
            buildingName: apartment.buildingName,
            address: apartment.address,
            tower: apartment.tower,
            unitNo: apartment.unitNo,
          }
        : null,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
      completedAt: project.completedAt,
    });
  }
}

/** Designer được mời thêm vào dự án. */
export class ProjectMemberResponseDto {
  /** `user_id` của designer */
  designerId: string;
  fullName: string;
  email: string;
  title: string | null;
  addedAt: Date;

  /** `member` phải được tải kèm `designer.user`. */
  static from(member: ProjectMember): ProjectMemberResponseDto {
    const user = member.designer?.user;
    if (!user)
      throw new Error('ProjectMember must be loaded with designer.user');
    return Object.assign(new ProjectMemberResponseDto(), {
      designerId: member.designerId,
      fullName: user.fullName,
      email: user.email,
      title: member.designer?.title ?? null,
      addedAt: member.createdAt,
    });
  }
}

export class RoomAssignmentResponseDto {
  roomId: string;
  roomName: string;
  floorId: string;
  designerId: string;
  designerName: string;

  /** `assignment` phải được tải kèm `room`, `designer.user`. */
  static from(assignment: RoomAssignment): RoomAssignmentResponseDto {
    const { room } = assignment;
    const user = assignment.designer?.user;
    if (!room || !user) {
      throw new Error(
        'RoomAssignment must be loaded with room and designer.user',
      );
    }
    return Object.assign(new RoomAssignmentResponseDto(), {
      roomId: assignment.roomId,
      roomName: room.name,
      floorId: room.floorId,
      designerId: assignment.designerId,
      designerName: user.fullName,
    });
  }
}

export class RoomAssignmentListResponseDto {
  items: RoomAssignmentResponseDto[];

  static from(items: RoomAssignment[]): RoomAssignmentListResponseDto {
    return Object.assign(new RoomAssignmentListResponseDto(), {
      items: items.map((a) => RoomAssignmentResponseDto.from(a)),
    });
  }
}

export class MovedRoomDraftsResponseDto {
  roomId: string;
  /** Chủ cũ của nháp */
  fromDesignerId: string;
  /** Người nhận: Member mới được giao phòng, hoặc Lead (bỏ giao / Lead nhận lại phòng) */
  toDesignerId: string;
  /** Số nháp đổi chủ (về DRAFT) */
  count: number;
}

/** Kết quả Lead giao phòng: phân công hiện tại + nháp đã đổi chủ (không nháp nào bị xóa). */
export class RoomAssignmentUpdateResponseDto extends RoomAssignmentListResponseDto {
  movedDrafts: MovedRoomDraftsResponseDto[];

  static fromResult(
    result: RoomAssignmentsUpdateResult,
  ): RoomAssignmentUpdateResponseDto {
    return Object.assign(new RoomAssignmentUpdateResponseDto(), {
      items: result.assignments.map((a) => RoomAssignmentResponseDto.from(a)),
      movedDrafts: result.movedDrafts.map((m) =>
        Object.assign(new MovedRoomDraftsResponseDto(), m),
      ),
    });
  }
}

export class TeamRoomDto {
  id: string;
  name: string;
  floorId: string;
}

export class TeamPersonResponseDto {
  /** `user_id` của designer */
  userId: string;
  name: string;
  email: string;
  /** Luôn null: hệ thống không lưu avatar (DB_CONTEXT v4 đã bỏ `users.avatar_url`) */
  avatar: string | null;
  /** Thời điểm vào đội; Lead = null */
  addedAt: Date | null;
  /** Phòng người này đang giữ */
  assignedRooms: TeamRoomDto[];

  static from(person: TeamPerson): TeamPersonResponseDto {
    return Object.assign(new TeamPersonResponseDto(), {
      userId: person.user.id,
      name: person.user.fullName,
      email: person.user.email,
      avatar: null,
      addedAt: person.addedAt,
      assignedRooms: person.rooms.map((r) => ({
        id: r.id,
        name: r.name,
        floorId: r.floorId,
      })),
    });
  }
}

export class ProjectTeamResponseDto {
  /** null = chưa có Lead */
  lead: TeamPersonResponseDto | null;
  members: TeamPersonResponseDto[];

  static from(team: ProjectTeam): ProjectTeamResponseDto {
    return Object.assign(new ProjectTeamResponseDto(), {
      lead: team.lead ? TeamPersonResponseDto.from(team.lead) : null,
      members: team.members.map((m) => TeamPersonResponseDto.from(m)),
    });
  }
}

export class ReassignedRoomResponseDto {
  roomId: string;
  roomName: string;
  floorId: string;
  /** Người rời đội đang giữ phòng */
  fromDesignerId: string;
  /** Lead nhận lại phòng */
  toDesignerId: string;
}

export class ProjectTeamUpdateResponseDto extends ProjectTeamResponseDto {
  /** Phòng của người rời đội, đã trả về Lead (nháp chưa gộp của họ cũng chuyển sang Lead, về DRAFT) */
  reassignedRooms: ReassignedRoomResponseDto[];

  static fromResult(result: TeamUpdateResult): ProjectTeamUpdateResponseDto {
    return Object.assign(
      new ProjectTeamUpdateResponseDto(),
      ProjectTeamResponseDto.from(result.team),
      {
        reassignedRooms: result.reassignedRooms.map((r) => ({
          roomId: r.room.id,
          roomName: r.room.name,
          floorId: r.room.floorId,
          fromDesignerId: r.fromDesignerId,
          toDesignerId: r.toDesignerId,
        })),
      },
    );
  }
}

/** Designer Staff có thể thêm vào đội. */
export class InvitableDesignerResponseDto {
  /** `user_id` của designer */
  id: string;
  fullName: string;
  email: string;
  /** Luôn null: hệ thống không lưu avatar (DB_CONTEXT v4 đã bỏ `users.avatar_url`) */
  avatarUrl: string | null;
}

export class InvitableDesignerListResponseDto {
  /** Sắp theo tên, tối đa 20 */
  items: InvitableDesignerResponseDto[];

  static from(users: User[]): InvitableDesignerListResponseDto {
    return Object.assign(new InvitableDesignerListResponseDto(), {
      items: users.map((u) => ({
        id: u.id,
        fullName: u.fullName,
        email: u.email,
        avatarUrl: null,
      })),
    });
  }
}

export class ProjectMemberListResponseDto {
  items: ProjectMemberResponseDto[];

  static from(items: ProjectMember[]): ProjectMemberListResponseDto {
    return Object.assign(new ProjectMemberListResponseDto(), {
      items: items.map((m) => ProjectMemberResponseDto.from(m)),
    });
  }
}

/** Chi tiết dự án: `apartment` đầy đủ kèm danh sách phòng (null = chưa khảo sát xong), đội thiết kế. */
export class ProjectDetailResponseDto extends ProjectResponseDto {
  declare apartment: ApartmentWithRoomsResponseDto | null;
  /** Member (Lead ở field `designer`) */
  members: ProjectMemberResponseDto[];
  /** Vai của người đang xem trong đội thiết kế; không phải designer của dự án = null */
  myProjectRole: ProjectRole | null;

  static fromDetail(detail: ProjectDetail): ProjectDetailResponseDto {
    return Object.assign(
      new ProjectDetailResponseDto(),
      ProjectResponseDto.from(detail.project),
      {
        apartment: detail.apartment
          ? ApartmentWithRoomsResponseDto.from(detail.apartment)
          : null,
        members: detail.members.map((m) => ProjectMemberResponseDto.from(m)),
        myProjectRole: detail.myProjectRole,
      },
    );
  }
}

export class ProjectRoomRefDto {
  id: string;
  name: string;
  floorId: string;
}

export class ProjectListItemResponseDto extends ProjectResponseDto {
  /** Vai của người đang xem trong đội thiết kế; không phải designer của dự án = null */
  myProjectRole: ProjectRole | null;
  /** Phòng người đang xem được giao */
  myRooms: ProjectRoomRefDto[];
}

export class ProjectPageResponseDto {
  items: ProjectListItemResponseDto[];
  page: number;
  limit: number;
  total: number;

  static from(page: Paginated<ProjectListItem>): ProjectPageResponseDto {
    return Object.assign(new ProjectPageResponseDto(), {
      items: page.items.map((item) =>
        Object.assign(
          new ProjectListItemResponseDto(),
          ProjectResponseDto.from(item.project),
          {
            myProjectRole: item.myProjectRole,
            myRooms: item.myRooms.map((r) => ({
              id: r.id,
              name: r.name,
              floorId: r.floorId,
            })),
          },
        ),
      ),
      page: page.page,
      limit: page.limit,
      total: page.total,
    });
  }
}
