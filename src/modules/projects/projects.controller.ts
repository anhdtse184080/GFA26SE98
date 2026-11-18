import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import {
  AddProjectMemberDto,
  AssignDesignerDto,
  CreateProjectDto,
  InvitableDesignersQueryDto,
  ListProjectsQueryDto,
  UpdateProjectDto,
  UpdateProjectTeamDto,
  UpdateRoomAssignmentsDto,
} from './dto/projects.dto.js';
import {
  InvitableDesignerListResponseDto,
  ProjectDetailResponseDto,
  ProjectMemberListResponseDto,
  ProjectMemberResponseDto,
  ProjectPageResponseDto,
  ProjectResponseDto,
  ProjectTeamResponseDto,
  ProjectTeamUpdateResponseDto,
  RoomAssignmentListResponseDto,
} from './dto/projects.response.dto.js';
import { ProjectTeamService } from './project-team.service.js';
import { ProjectsService } from './projects.service.js';

/** `/projects`. Supplier không có quyền nào (DB_CONTEXT §6 quy tắc 2). */
@ApiTags('projects')
@Controller('projects')
export class ProjectsController {
  constructor(
    private readonly projects: ProjectsService,
    private readonly team: ProjectTeamService,
  ) {}

  /** Danh sách dự án của tôi (Customer/Staff/Designer) hoặc tất cả (Admin); lọc theo trạng thái, từ khóa; có phân trang. */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get()
  async list(
    @Query() query: ListProjectsQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectPageResponseDto> {
    const page = await this.projects.list(actor, {
      page: query.page,
      limit: query.limit,
      status: query.status,
      keyword: query.q,
    });
    return ProjectPageResponseDto.from(page);
  }

  /**
   * Staff tạo dự án (DRAFT, chưa có căn hộ) cho customer theo email; Staff tạo là Staff phụ trách.
   * Căn hộ do Lead khảo sát, tạo khi customer xác nhận (`/site-surveys`).
   * Email chưa đăng ký customer → 404 USER_NOT_FOUND; chưa ACTIVE → 422 USER_NOT_ACTIVE.
   */
  @Roles('STAFF')
  @Post()
  async create(
    @Body() dto: CreateProjectDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectResponseDto> {
    const project = await this.projects.create(actor, {
      customerEmail: dto.customerEmail,
      title: dto.title,
      description: dto.description ?? null,
      householdSize: dto.householdSize ?? null,
      preferredStyleId: dto.preferredStyleId ?? null,
      budgetMin: dto.budgetMin,
      budgetMax: dto.budgetMax,
      budgetTolerancePercent:
        dto.budgetTolerancePercent === undefined
          ? null
          : String(dto.budgetTolerancePercent),
    });
    return ProjectResponseDto.from(project);
  }

  /** Chi tiết dự án kèm căn hộ và danh sách phòng (không thuộc quyền xem → 404). */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get(':id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectDetailResponseDto> {
    return ProjectDetailResponseDto.fromDetail(
      await this.projects.getDetail(id, actor),
    );
  }

  /**
   * Staff phụ trách / Admin giao (hoặc đổi) Lead, giữ các Member; Lead cũ thành Member (phòng không đổi).
   * Designer không tồn tại → 404 DESIGNER_NOT_FOUND; chưa ACTIVE → 422 USER_NOT_ACTIVE; đang không nhận dự án
   * → 422 DESIGNER_NOT_AVAILABLE; dự án đã kết thúc → 422 INVALID_PROJECT_STATUS.
   */
  @Roles('STAFF', 'ADMIN')
  @Put(':id/designer')
  async assignDesigner(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AssignDesignerDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectResponseDto> {
    return ProjectResponseDto.from(
      await this.team.assignLead(id, actor, dto.designerId),
    );
  }

  /** Đội thiết kế: Lead, Member, phòng mỗi người giữ. Staff phụ trách, Admin, Lead / Member của dự án. */
  @Roles('ADMIN', 'STAFF', 'DESIGNER')
  @Get(':id/team')
  async getTeam(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectTeamResponseDto> {
    return ProjectTeamResponseDto.from(await this.team.getTeam(id, actor));
  }

  /**
   * Staff phụ trách / Admin thay cả đội (1 Lead + 0..n Member) trong một transaction. Người rời đội: phòng trả về Lead
   * (`reassignedRooms`), nháp chưa gộp chuyển sang Lead và về DRAFT. Lead gọi → 403 TEAM_MANAGED_BY_STAFF;
   * Lead nằm trong `memberIds` → 400; dự án đã kết thúc → 422 INVALID_PROJECT_STATUS.
   */
  @Roles('STAFF', 'ADMIN', 'DESIGNER')
  @Put(':id/team')
  async replaceTeam(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateProjectTeamDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectTeamUpdateResponseDto> {
    return ProjectTeamUpdateResponseDto.fromResult(
      await this.team.replaceTeam(id, actor, {
        leadId: dto.leadId,
        memberIds: dto.memberIds,
      }),
    );
  }

  /**
   * TẠM (TODO(ai)): Staff phụ trách / Admin đưa dự án REQUIREMENT_ANALYSIS (khách đã ký hợp đồng và trả cọc) đã có
   * designer sang IN_DESIGN. Chưa giao designer → 422 DESIGNER_NOT_ASSIGNED; dự án ở trạng thái khác (vd CONTRACT_PENDING
   * chưa trả cọc) → 422 INVALID_PROJECT_STATUS_TRANSITION. Bỏ khi AI phân tích yêu cầu tự chuyển giai đoạn.
   */
  @Roles('STAFF', 'ADMIN')
  @Post(':id/design-kickoff')
  @HttpCode(HttpStatus.OK)
  async kickOffDesign(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectResponseDto> {
    return ProjectResponseDto.from(
      await this.projects.kickOffDesign(id, actor),
    );
  }

  /** Member của dự án (Lead ở field `designer` của dự án). */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get(':id/members')
  async listMembers(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectMemberListResponseDto> {
    return ProjectMemberListResponseDto.from(
      await this.team.listMembers(id, actor),
    );
  }

  /**
   * Staff phụ trách / Admin tìm designer ACTIVE chưa thuộc đội (`q`: tên hoặc email; sắp theo tên, tối đa 20).
   * Designer gọi → 403 TEAM_MANAGED_BY_STAFF.
   */
  @Roles('STAFF', 'ADMIN', 'DESIGNER')
  @Get(':id/invitable-designers')
  async listInvitableDesigners(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: InvitableDesignersQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<InvitableDesignerListResponseDto> {
    return InvitableDesignerListResponseDto.from(
      await this.team.listInvitableDesigners(id, actor, query.q),
    );
  }

  /**
   * Staff phụ trách / Admin thêm designer ACTIVE làm Member. Đã thuộc đội → 409 PROJECT_MEMBER_EXISTS; chưa có Lead
   * → 422 DESIGNER_NOT_ASSIGNED; Lead / designer gọi → 403 TEAM_MANAGED_BY_STAFF.
   */
  @Roles('STAFF', 'ADMIN', 'DESIGNER')
  @Post(':id/members')
  async addMember(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AddProjectMemberDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectMemberResponseDto> {
    return ProjectMemberResponseDto.from(
      await this.team.addMember(id, actor, dto.designerId),
    );
  }

  /**
   * Staff phụ trách / Admin bỏ Member: phòng của người đó trả về Lead, nháp chưa gộp chuyển sang Lead (về DRAFT).
   * `designerId` là Lead → 422 LEAD_REPLACEMENT_REQUIRED; Lead / designer gọi → 403 TEAM_MANAGED_BY_STAFF.
   */
  @Roles('STAFF', 'ADMIN', 'DESIGNER')
  @Delete(':id/members/:designerId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeMember(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('designerId', new ParseUUIDPipe()) designerId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<void> {
    await this.team.removeMember(id, actor, designerId);
  }

  /** Phòng đã giao và người phụ trách. */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get(':id/room-assignments')
  async listRoomAssignments(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<RoomAssignmentListResponseDto> {
    return RoomAssignmentListResponseDto.from(
      await this.team.listRoomAssignments(id, actor),
    );
  }

  /**
   * Lead giao phòng cho Lead hoặc Member (`designerId` null = bỏ giao); phòng không liệt kê giữ nguyên.
   * Phòng đổi người thì nháp của phòng bị xóa; giao cho chính Lead thì nháp chuyển sang Lead và về DRAFT.
   * 422 ROOM_NOT_IN_APARTMENT | DESIGNER_NOT_IN_PROJECT.
   */
  @Roles('DESIGNER')
  @Put(':id/room-assignments')
  async updateRoomAssignments(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateRoomAssignmentsDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<RoomAssignmentListResponseDto> {
    return RoomAssignmentListResponseDto.from(
      await this.team.updateRoomAssignments(id, actor, dto.assignments),
    );
  }

  /** Staff phụ trách / Admin sửa thông tin dự án, chỉ khi DRAFT (422 PROJECT_NOT_EDITABLE). */
  @Roles('STAFF', 'ADMIN')
  @Patch(':id')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateProjectDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectResponseDto> {
    const project = await this.projects.update(id, actor, {
      title: dto.title,
      description: dto.description,
      householdSize: dto.householdSize,
      preferredStyleId: dto.preferredStyleId,
      budgetMin: dto.budgetMin,
      budgetMax: dto.budgetMax,
      budgetTolerancePercent:
        dto.budgetTolerancePercent === undefined
          ? undefined
          : String(dto.budgetTolerancePercent),
    });
    return ProjectResponseDto.from(project);
  }
}
