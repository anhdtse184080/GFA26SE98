import type { Paginated } from '../../../common/pagination/paginated.js';
import { ApartmentWithRoomsResponseDto } from '../../apartments/dto/apartments.response.dto.js';
import type { User } from '../../users/entities/user.entity.js';
import type { ProjectMember } from '../entities/project-member.entity.js';
import type { Project, ProjectStatus } from '../entities/project.entity.js';
import type { RoomAssignment } from '../entities/room-assignment.entity.js';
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
  apartment: ProjectApartmentSummaryDto;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;

  /** `project` phải được tải kèm `apartment`, `customer`, `staff`, `preferredStyle`, `designer.user`. */
  static from(project: Project): ProjectResponseDto {
    const { apartment, customer, staff } = project;
    if (!apartment || !customer || !staff) {
      throw new Error(
        'Project must be loaded with apartment, customer and staff',
      );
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
      apartment: {
        id: apartment.id,
        buildingName: apartment.buildingName,
        address: apartment.address,
        tower: apartment.tower,
        unitNo: apartment.unitNo,
      },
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

/** Designer Lead có thể mời vào dự án. */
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

/** Chi tiết dự án: `apartment` đầy đủ kèm danh sách phòng, đội thiết kế. */
export class ProjectDetailResponseDto extends ProjectResponseDto {
  declare apartment: ApartmentWithRoomsResponseDto;
  /** Member (Lead ở field `designer`) */
  members: ProjectMemberResponseDto[];
  /** Vai của người đang xem trong đội thiết kế; không phải designer của dự án = null */
  myProjectRole: ProjectRole | null;

  static fromDetail(detail: ProjectDetail): ProjectDetailResponseDto {
    return Object.assign(
      new ProjectDetailResponseDto(),
      ProjectResponseDto.from(detail.project),
      {
        apartment: ApartmentWithRoomsResponseDto.from(detail.apartment),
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
