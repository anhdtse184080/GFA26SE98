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
  UpdateRoomAssignmentsDto,
} from './dto/projects.dto.js';
import {
  InvitableDesignerListResponseDto,
  ProjectDetailResponseDto,
  ProjectMemberListResponseDto,
  ProjectMemberResponseDto,
  ProjectPageResponseDto,
  ProjectResponseDto,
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
   * Staff tạo dự án (DRAFT) trên căn hộ của customer; Staff tạo là Staff phụ trách.
   * Chủ căn không còn ACTIVE → 422 USER_NOT_ACTIVE; căn đang có dự án chưa kết thúc → 409 APARTMENT_HAS_ACTIVE_PROJECT.
   */
  @Roles('STAFF')
  @Post()
  async create(
    @Body() dto: CreateProjectDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectResponseDto> {
    const project = await this.projects.create(actor, {
      apartmentId: dto.apartmentId,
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
   * Staff phụ trách / Admin giao (hoặc đổi) designer. Designer không tồn tại → 404 DESIGNER_NOT_FOUND;
   * chưa ACTIVE → 422 USER_NOT_ACTIVE; đang không nhận dự án → 422 DESIGNER_NOT_AVAILABLE; dự án đã kết thúc → 422 PROJECT_CLOSED.
   */
  @Roles('STAFF', 'ADMIN')
  @Put(':id/designer')
  async assignDesigner(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AssignDesignerDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProjectResponseDto> {
    return ProjectResponseDto.from(
      await this.projects.assignDesigner(id, actor, dto.designerId),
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
   * Lead tìm designer ACTIVE chưa thuộc đội để mời (`q`: tên hoặc email; sắp theo tên, tối đa 20).
   * Không phải Lead → 403 NOT_PROJECT_DESIGNER; dự án đã kết thúc → 422 PROJECT_CLOSED.
   */
  @Roles('DESIGNER')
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

  /** Lead mời designer ACTIVE làm Member. Đã thuộc đội → 409 PROJECT_MEMBER_EXISTS; không phải Lead → 403 NOT_PROJECT_DESIGNER. */
  @Roles('DESIGNER')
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

  /** Lead xóa Member, kèm phân công phòng và nháp chưa gộp của người đó. */
  @Roles('DESIGNER')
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
