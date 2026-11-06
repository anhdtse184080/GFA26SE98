import {
  Body,
  Controller,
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
  AssignDesignerDto,
  CreateProjectDto,
  ListProjectsQueryDto,
  UpdateProjectDto,
} from './dto/projects.dto.js';
import {
  ProjectDetailResponseDto,
  ProjectPageResponseDto,
  ProjectResponseDto,
} from './dto/projects.response.dto.js';
import { ProjectsService } from './projects.service.js';

/** `/projects`. Supplier không có quyền nào (DB_CONTEXT §6 quy tắc 2). */
@ApiTags('projects')
@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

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
   * TẠM (TODO(contract)): Staff phụ trách / Admin đưa dự án DRAFT | CONTRACT_PENDING | REQUIREMENT_ANALYSIS đã có designer
   * sang IN_DESIGN, không qua ký hợp đồng và thanh toán đợt cọc. Chưa giao designer → 422 DESIGNER_NOT_ASSIGNED.
   * Bỏ khi có luồng hợp đồng thật.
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
