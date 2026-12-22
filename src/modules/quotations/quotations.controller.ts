import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import {
  MultiFileUpload,
  type UploadedFileFields,
} from '../../common/upload/multi-file-upload.js';
import {
  ExtendQuotationDto,
  HandoverRevisionRequestDto,
  QuotationFileQueryDto,
  QuotationRevisionRequestDto,
  UpdateQuotationDto,
  UploadHandoverAssetsDto,
} from './dto/quotations.dto.js';
import {
  HandoverResponseDto,
  QuotationResponseDto,
  QuotationSummaryResponseDto,
} from './dto/quotations.response.dto.js';
import {
  HandoverService,
  invalidAssetFile,
  MAX_HANDOVER_FILES_PER_UPLOAD,
  MAX_HANDOVER_UPLOAD_BYTES,
} from './handover.service.js';
import {
  type QuotationDetail,
  QuotationsService,
} from './quotations.service.js';

const toResponse = (d: QuotationDetail): QuotationResponseDto =>
  QuotationResponseDto.fromDetail(d.quotation, d.items, d.budgetLimit, {
    used: d.changeRequestsUsed,
    limit: d.changeRequestLimit,
  });

const HANDOVER_UPLOAD_BODY = {
  schema: {
    type: 'object',
    required: ['files', 'assetType'],
    properties: {
      files: { type: 'array', items: { type: 'string', format: 'binary' } },
      assetType: {
        type: 'string',
        enum: ['RENDER_IMAGE', 'MODEL_3D', 'DOCUMENT'],
      },
    },
  },
};

/**
 * Báo giá tổng (Core 5): tạo tự động (DRAFT) khi khách duyệt bản RENDER_3D. Staff phụ trách / Admin gửi;
 * khách chấp nhận hoặc yêu cầu đổi. Xem: ai xem được dự án (Customer chỉ bản đã gửi); Supplier không xem.
 * Bàn giao (sau khi báo giá ACCEPTED): `/design-versions/:id/handover-*`, `/design-assets/:id` (`HandoverService`).
 */
@ApiTags('quotations')
@Controller()
export class QuotationsController {
  constructor(
    private readonly quotations: QuotationsService,
    private readonly handover: HandoverService,
  ) {}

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

  /**
   * Staff phụ trách / Admin gia hạn báo giá đã gửi mà khách chưa trả lời, kể cả đã hết hạn; nội dung và giá giữ nguyên,
   * email khách. 422 INVALID_QUOTATION_STATUS_TRANSITION (không ở SENT) | QUOTATION_VALID_UNTIL_PAST |
   * QUOTATION_VALID_UNTIL_NOT_LATER (không sau hạn hiện tại).
   */
  @Roles('ADMIN', 'STAFF')
  @Post('quotations/:id/extension')
  @HttpCode(HttpStatus.OK)
  async extend(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ExtendQuotationDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<QuotationResponseDto> {
    return toResponse(await this.quotations.extend(id, actor, dto.validUntil));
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
   * Hết lượt (mỗi vòng 3D tối đa `contracts.max_revisions_per_stage` lần) → 422 QUOTATION_CHANGE_LIMIT_REACHED
   * (`details`: `{ limit, used }`); khách vẫn chấp nhận được.
   */
  @Roles('CUSTOMER')
  @Post('quotations/:id/revision-requests')
  async requestChanges(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: QuotationRevisionRequestDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<QuotationResponseDto> {
    return toResponse(
      await this.quotations.requestChanges(id, dto.reason, actor, dto.items),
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

  // ---------- Bàn giao ----------

  /** Hồ sơ bàn giao của bản RENDER_3D cuối kèm trạng thái (Customer, Staff phụ trách, Admin, Lead, Member). */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('design-versions/:id/handover-assets')
  async handoverAssets(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<HandoverResponseDto> {
    return HandoverResponseDto.from(await this.handover.getHandover(id, actor));
  }

  /**
   * Lead thêm file hồ sơ (multipart `files`, tối đa 10 file/lần, cùng một `assetType`): RENDER_IMAGE .png/.jpg ≤ 20 MB
   * (≤ 30 file), MODEL_3D .glb ≤ 100 MB (≤ 10 file), DOCUMENT .pdf/.csv/.xlsx ≤ 20 MB (≤ 20 file). Chỉ khi chưa nộp hoặc
   * khách yêu cầu sửa. Khách chưa trả đợt chọn sản phẩm (RENDER_3D) → 422 PREVIOUS_MILESTONE_UNPAID (kiểm trước khi
   * lưu file). Sai định dạng → 422 INVALID_ASSET_FILE; quá số file → 422 HANDOVER_ASSET_LIMIT_REACHED.
   */
  @Roles('DESIGNER')
  @Post('design-versions/:id/handover-assets')
  @UseInterceptors(
    MultiFileUpload(
      { files: MAX_HANDOVER_FILES_PER_UPLOAD },
      MAX_HANDOVER_UPLOAD_BYTES,
      () => invalidAssetFile(),
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(HANDOVER_UPLOAD_BODY)
  async uploadHandoverAssets(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UploadHandoverAssetsDto,
    @UploadedFiles() uploaded: UploadedFileFields | undefined,
    @CurrentUser() actor: AuthUser,
  ): Promise<HandoverResponseDto> {
    return HandoverResponseDto.from(
      await this.handover.uploadAssets(
        id,
        actor,
        dto.assetType,
        uploaded?.files ?? [],
      ),
    );
  }

  /** Lead xóa một file hồ sơ (chưa nộp / khách yêu cầu sửa). File bản vẽ DXF và file khác → 404 DESIGN_ASSET_NOT_FOUND. */
  @Roles('DESIGNER')
  @Delete('design-assets/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteHandoverAsset(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<void> {
    await this.handover.deleteAsset(id, actor);
  }

  /**
   * Tải một file hồ sơ; Customer chỉ sau khi duyệt bản cuối và trả đợt bàn giao (không thì 403 DOWNLOAD_FORBIDDEN,
   * `details.reason`: `NOT_APPROVED` | `PAYMENT_REQUIRED`).
   */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('design-assets/:id/file')
  @ApiProduces(
    'image/png',
    'image/jpeg',
    'model/gltf-binary',
    'application/pdf',
    'text/csv',
  )
  async downloadHandoverAsset(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.handover.downloadAsset(id, actor);
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    });
  }

  /**
   * Xem trước một file hồ sơ, trả `inline`, `Cache-Control: private, no-store`: RENDER_IMAGE → JPEG thu nhỏ (cạnh dài
   * ≤ 1280 px) có watermark; MODEL_3D → .glb gốc; DOCUMENT → 404 PREVIEW_NOT_AVAILABLE. Customer xem được khi hồ sơ
   * SUBMITTED | APPROVED (không cần trả đợt cuối; trước đó → 403 DOWNLOAD_FORBIDDEN, `details.reason = NOT_SUBMITTED`).
   * Không xem được dự án → 404 DESIGN_ASSET_NOT_FOUND. Ảnh concept → ảnh gốc, cùng quyền xem concept.
   */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('design-assets/:id/preview')
  @Header('Cache-Control', 'private, no-store')
  @ApiProduces('image/jpeg', 'image/png', 'model/gltf-binary')
  async previewHandoverAsset(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.handover.previewAsset(id, actor);
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`,
    });
  }

  /**
   * Lead nộp hồ sơ (≥ 1 ảnh render, không thì 422 HANDOVER_INCOMPLETE): đợt FINAL_PACKAGE có `reviewDeadline`, email
   * khách. Khách chưa trả đợt chọn sản phẩm (RENDER_3D) → 422 PREVIOUS_MILESTONE_UNPAID.
   */
  @Roles('DESIGNER')
  @Post('design-versions/:id/handover-submission')
  @HttpCode(HttpStatus.OK)
  async submitHandover(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<HandoverResponseDto> {
    return HandoverResponseDto.from(await this.handover.submit(id, actor));
  }

  /** Khách duyệt bản cuối: đợt FINAL_PACKAGE → INVOICED, khách tải được DXF + hồ sơ, email yêu cầu thanh toán. */
  @Roles('CUSTOMER')
  @Post('design-versions/:id/handover-approval')
  @HttpCode(HttpStatus.OK)
  async approveHandover(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<HandoverResponseDto> {
    return HandoverResponseDto.from(await this.handover.approve(id, actor));
  }

  /** Khách yêu cầu sửa hồ sơ kèm lý do (không tạo version, không tính lượt sửa); Lead sửa rồi nộp lại. */
  @Roles('CUSTOMER')
  @Post('design-versions/:id/handover-revision-requests')
  async requestHandoverChanges(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: HandoverRevisionRequestDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<HandoverResponseDto> {
    return HandoverResponseDto.from(
      await this.handover.requestChanges(id, dto.reason, actor),
    );
  }
}
