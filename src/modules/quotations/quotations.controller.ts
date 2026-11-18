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
  Query,
  StreamableFile,
} from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import {
  QuotationFileQueryDto,
  QuotationRevisionRequestDto,
  UpdateQuotationDto,
} from './dto/quotations.dto.js';
import {
  QuotationResponseDto,
  QuotationSummaryResponseDto,
} from './dto/quotations.response.dto.js';
import {
  type QuotationDetail,
  QuotationsService,
} from './quotations.service.js';

const toResponse = (d: QuotationDetail): QuotationResponseDto =>
  QuotationResponseDto.fromDetail(d.quotation, d.items, d.budgetLimit);

/**
 * Báo giá tổng (Core 5): tạo tự động (DRAFT) khi khách duyệt bản RENDER_3D. Staff phụ trách / Admin gửi;
 * khách chấp nhận hoặc yêu cầu đổi. Xem: ai xem được dự án (Customer chỉ bản đã gửi); Supplier không xem.
 */
@ApiTags('quotations')
@Controller()
export class QuotationsController {
  constructor(private readonly quotations: QuotationsService) {}

  /** Báo giá của dự án, `revisionNo` giảm dần (Customer không thấy bản DRAFT). */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('projects/:projectId/quotations')
  async list(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<QuotationSummaryResponseDto[]> {
    const list = await this.quotations.list(projectId, actor);
    return list.map((q) => QuotationSummaryResponseDto.from(q));
  }

  /** Chi tiết kèm `items`, `costBreakdown`, `budget`, `withinBudget`. Không xem được / Customer với DRAFT → 404. */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('quotations/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<QuotationResponseDto> {
    return toResponse(await this.quotations.getDetail(id, actor));
  }

  /** Staff phụ trách / Admin sửa hạn hiệu lực khi DRAFT (422 INVALID_QUOTATION_STATUS_TRANSITION | QUOTATION_VALID_UNTIL_PAST). */
  @Roles('ADMIN', 'STAFF')
  @Patch('quotations/:id')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateQuotationDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<QuotationResponseDto> {
    return toResponse(
      await this.quotations.update(id, actor, { validUntil: dto.validUntil }),
    );
  }

  /** Staff phụ trách / Admin gửi khách: DRAFT → SENT (chưa có hạn → +14 ngày), email khách. */
  @Roles('ADMIN', 'STAFF')
  @Post('quotations/:id/sending')
  @HttpCode(HttpStatus.OK)
  async send(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<QuotationResponseDto> {
    return toResponse(await this.quotations.send(id, actor));
  }

  /** Khách chấp nhận: SENT → ACCEPTED. Hết hạn → 422 QUOTATION_EXPIRED. */
  @Roles('CUSTOMER')
  @Post('quotations/:id/acceptance')
  @HttpCode(HttpStatus.OK)
  async accept(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<QuotationResponseDto> {
    return toResponse(await this.quotations.accept(id, actor));
  }

  /**
   * Khách yêu cầu đổi kèm lý do: SENT → CHANGES_REQUESTED, bản RENDER_3D đã duyệt → REVISION_REQUESTED
   * (lý do ghi `revision_requests`), dự án → PRODUCT_SELECTION. Lần duyệt sau tạo báo giá mới.
   */
  @Roles('CUSTOMER')
  @Post('quotations/:id/revision-requests')
  async requestChanges(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: QuotationRevisionRequestDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<QuotationResponseDto> {
    return toResponse(
      await this.quotations.requestChanges(id, dto.reason, actor),
    );
  }

  /** Tải BOM `?format=csv|pdf` (sinh lúc tải). */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('quotations/:id/file')
  @ApiProduces('text/csv', 'application/pdf')
  async downloadFile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: QuotationFileQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.quotations.downloadFile(id, query.format, actor);
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `attachment; filename="${file.fileName}"`,
    });
  }
}
