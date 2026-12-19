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
  StreamableFile,
  UploadedFile,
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
  requiredFile,
  SingleFileUpload,
  type UploadedFileData,
} from '../../common/upload/single-file-upload.js';
import type { ProductFile } from '../products/products.service.js';
import { DesignCommentsService } from './design-comments.service.js';
import {
  DesignConceptsService,
  invalidConceptImage,
  MAX_CONCEPT_IMAGE_BYTES,
  MAX_CONCEPT_IMAGES,
} from './design-concepts.service.js';
import { DesignLayoutReopenService } from './design-layout-reopen.service.js';
import { DesignProductsService } from './design-products.service.js';
import { DesignQuantitiesService } from './design-quantities.service.js';
import { DesignRoomUploadsService } from './design-room-uploads.service.js';
import { DesignRoomsService } from './design-rooms.service.js';
import {
  DesignUploadsService,
  invalidDxfFile,
  MAX_DXF_BYTES,
  MAX_DXF_FILES,
} from './design-uploads.service.js';
import { DesignsService } from './designs.service.js';
import {
  ComparisonQueryDto,
  CreateCommentDto,
  CreateConceptDto,
  CreateRevisionRequestDto,
  DesignFileQueryDto,
  ElementModelQueryDto,
  ListDesignVersionsQueryDto,
  ProductOptionsQueryDto,
  QuantitiesQueryDto,
  ReopenLayoutDto,
  RoomDraftUploadDto,
  SaveDesignEditDto,
  SaveRoomDraftDto,
  CommentStatusQueryDto,
  UpdateCommentStatusDto,
  UpdateConceptDto,
  UpdateRoomDraftStatusDto,
  UploadDesignVersionDto,
} from './dto/designs.dto.js';
import {
  CommentListResponseDto,
  CommentResponseDto,
  ConceptResponseDto,
  DesignVersionDetailResponseDto,
  LayoutUploadResponseDto,
  SavedEditResponseDto,
  DesignVersionListResponseDto,
  ProductOptionPageResponseDto,
  VersionQuantitiesResponseDto,
  RevisionRequestResponseDto,
  RoomDraftListResponseDto,
  RoomDraftResponseDto,
  RoomDraftUploadResponseDto,
  VersionComparisonResponseDto,
} from './dto/designs.response.dto.js';

/** Swagger: form tạo concept (ảnh + tên + mô tả). */
const CONCEPT_BODY = {
  schema: {
    type: 'object',
    required: ['files', 'title'],
    properties: {
      files: { type: 'array', items: { type: 'string', format: 'binary' } },
      title: { type: 'string' },
      description: { type: 'string' },
    },
  },
};

/** Swagger: thêm ảnh concept. */
const CONCEPT_IMAGES_BODY = {
  schema: {
    type: 'object',
    required: ['files'],
    properties: {
      files: { type: 'array', items: { type: 'string', format: 'binary' } },
    },
  },
};

/** Swagger: form upload DXF (các file theo tầng + các field text). */
const UPLOAD_BODY = {
  schema: {
    type: 'object',
    required: ['title'],
    properties: {
      files: {
        type: 'array',
        items: { type: 'string', format: 'binary' },
        description: 'Mỗi tầng một file DXF, cùng thứ tự với floors',
      },
      file: {
        type: 'string',
        format: 'binary',
        description: 'Kiểu cũ: một file cho tầng thấp nhất (không gửi floors)',
      },
      floors: {
        type: 'string',
        description:
          'JSON: [{"floorId":"…"} | {"level":2,"name":"Tầng 2","floorHeightMm":3300}]',
      },
      addressedCommentIds: {
        type: 'string',
        description: 'JSON: ["commentId", …] → ADDRESSED ở version mới',
      },
      roomDraftIds: {
        type: 'string',
        description:
          'JSON: ["draftId", …] nháp phòng READY của bản hiện tại, gộp luôn vào version mới',
      },
      title: { type: 'string' },
      description: { type: 'string' },
      revisionType: { type: 'string', enum: ['MINOR', 'MAJOR'] },
      wallHeight: { type: 'number', example: 2.7 },
    },
  },
};

/**
 * Thiết kế Core 3 – mặt bằng 2D: `/projects/:projectId/design-versions`, `/design-versions/:id/...`, `/comments/:id/status`.
 * Xem: Customer / Designer / Staff của dự án và Admin (người ngoài dự án → 404). Không có DELETE (không xóa version, comment).
 */
@ApiTags('designs')
@Controller()
export class DesignsController {
  constructor(
    private readonly designs: DesignsService,
    private readonly designUploads: DesignUploadsService,
    private readonly designComments: DesignCommentsService,
    private readonly designProducts: DesignProductsService,
    private readonly designRooms: DesignRoomsService,
    private readonly designRoomUploads: DesignRoomUploadsService,
    private readonly designConcepts: DesignConceptsService,
    private readonly designLayoutReopen: DesignLayoutReopenService,
    private readonly designQuantities: DesignQuantitiesService,
  ) {}

  /**
   * Designer của dự án upload DXF mặt bằng theo tầng (multipart, mỗi file ≤ 20 MB): field `files` + `floors` (JSON,
   * cùng thứ tự; tầng có sẵn `{floorId}` hoặc tầng mới `{level, name, floorHeightMm}`), hoặc kiểu cũ một field `file`.
   * Một lần upload = một version cho cả nhà; tầng không upload chép từ bản trước. `addressedCommentIds` (JSON: comment
   * gốc OPEN đang hiện ở bản hiện tại) → ADDRESSED; id sai hoặc gửi kèm bản đầu của giai đoạn → 400
   * INVALID_ADDRESSED_COMMENTS (`details.invalidCommentIds`, kiểm trước khi lưu file). Bản đầu không gửi `revisionType`;
   * từ bản 2 bắt buộc MINOR | MAJOR; hết lượt Major → 422 REVISION_LIMIT_REACHED. File không phải DXF / `floors` không
   * khớp số file → 400. Chỉ upload ở bước mặt bằng (dự án IN_DESIGN, tạo LAYOUT_2D): dự án PRODUCT_SELECTION → 422
   * LAYOUT_LOCKED_IN_PRODUCTS (bước 3D chỉ đổi món). Tường / cửa theo khảo sát: từ bản 2, tầng đã có bản vẽ mà tường
   * hoặc cửa khác bản trước (sai số 1 mm) → 422 STRUCTURE_CHANGED (`details`: `floorId`, `wallsChanged`,
   * `changedHandles` ≤ 20). Phòng đang giao cho Member: thay đổi của file trong phòng đó bị bỏ qua (món giữ như bản
   * trước, nháp Member không đụng) và trả ở `ignoredChanges` (`floorId`, `roomId`, `roomName`, `memberId`, `memberName`,
   * `op`, `handle`, `blockName`, `reason` = ROOM_ASSIGNED_TO_MEMBER); phòng khác vẫn nhận. Hiếm: không trả về được (file
   * thiếu block / handle) → 422 MEMBER_ROOMS_CHANGED.
   * `roomDraftIds` (JSON): nháp phòng READY của bản hiện tại gộp luôn vào version này, không cần gộp riêng qua edits:
   * thay đổi vị trí của nháp áp lên file Lead (tầng Lead không upload thì áp lên file bản trước), comment Member đánh
   * dấu trong nháp → ADDRESSED, nháp bị xóa; `revisionType` Lead chọn như thường. Response thêm `mergedDraftIds` và
   * `layoutMerge` (`addedHandles`, `skipped`: thay đổi không áp được; không gửi nháp → null). Nháp không có / của bản
   * khác → 400 INVALID_ROOM_DRAFTS; chưa READY → 422 ROOM_DRAFT_NOT_READY; nháp đổi trong lúc gộp → 409
   * ROOM_DRAFT_CHANGED; bản hiện tại vừa đổi → 409 DESIGN_VERSION_CONFLICT.
   */
  @Roles('DESIGNER')
  @Post('projects/:projectId/design-versions')
  @UseInterceptors(
    MultiFileUpload({ files: MAX_DXF_FILES, file: 1 }, MAX_DXF_BYTES, () =>
      invalidDxfFile(),
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(UPLOAD_BODY)
  async upload(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body() dto: UploadDesignVersionDto,
    @UploadedFiles() uploaded: UploadedFileFields | undefined,
    @CurrentUser() actor: AuthUser,
  ): Promise<LayoutUploadResponseDto> {
    return LayoutUploadResponseDto.fromUpload(
      await this.designUploads.uploadLayout(
        projectId,
        actor,
        {
          title: dto.title,
          description: dto.description ?? null,
          revisionType: dto.revisionType ?? null,
          wallHeight: dto.wallHeight,
          floors: dto.floors,
          addressedCommentIds: dto.addressedCommentIds ?? [],
          roomDraftIds: dto.roomDraftIds ?? [],
        },
        { files: uploaded?.files ?? [], file: uploaded?.file?.[0] },
      ),
    );
  }

  /** Version của một giai đoạn (`versionType`, mặc định LAYOUT_2D; cũ trước), kèm nhãn và số lượt Major còn lại. */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('projects/:projectId/design-versions')
  async list(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Query() query: ListDesignVersionsQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<DesignVersionListResponseDto> {
    return DesignVersionListResponseDto.from(
      await this.designs.listVersions(projectId, actor, query.versionType),
    );
  }

  /** Chi tiết version: các tầng (scene: tường, cửa kèm tường chứa cửa, phòng; link DXF), danh sách món của cả nhà. */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('design-versions/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<DesignVersionDetailResponseDto> {
    return DesignVersionDetailResponseDto.fromDetail(
      await this.designs.getVersion(id, actor),
    );
  }

  /**
   * Tải file DXF của một tầng (`floorId`, bắt buộc khi version nhiều tầng). Chỉ Lead và Admin; Member → 403
   * `DOWNLOAD_FORBIDDEN` (`details.reason = USE_ROOM_FILE`, dùng `GET /design-versions/:id/room-file`);
   * Customer / Staff: chỉ sau khi khách duyệt bản cuối (hồ sơ bàn giao) và trả đợt bàn giao, không thì 403
   * `DOWNLOAD_FORBIDDEN` (`details.reason`: `NOT_APPROVED` | `PAYMENT_REQUIRED`).
   */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('design-versions/:id/file')
  @ApiProduces('application/dxf')
  async download(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: DesignFileQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.designs.downloadFile(id, actor, query.floorId);
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `attachment; filename="${file.fileName}"`,
    });
  }

  /**
   * Khách yêu cầu sửa bản hiện tại. Bản do hệ thống tạo mà Designer chưa lưu / upload lần nào (`awaitingDesigner`)
   * → 422 VERSION_NOT_SUBMITTED_BY_DESIGNER.
   */
  @Roles('CUSTOMER')
  @Post('design-versions/:id/revision-requests')
  async requestRevision(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateRevisionRequestDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<RevisionRequestResponseDto> {
    return RevisionRequestResponseDto.from(
      await this.designs.requestRevision(id, actor, dto.content),
    );
  }

  /**
   * Concept: khách chọn 1 concept đã nộp (các concept khác giữ nguyên); đã chọn rồi → 422 STAGE_ALREADY_APPROVED.
   * Khách duyệt bản hiện tại hoặc một bản cũ; các bản mới hơn → SUPERSEDED. Còn comment gốc OPEN → 422 COMMENTS_OPEN.
   * Mặt bằng: còn món "Chưa xác định" → 422 UNKNOWN_BLOCKS; tạo bản RENDER_3D đầu tiên, dự án → PRODUCT_SELECTION.
   * Sản phẩm: không món nào chọn sản phẩm ngừng bán / supplier ngừng hợp tác (422 PRODUCTS_UNAVAILABLE,
   * `details.elements[]` = `{ elementId, productId, productName }`), mọi món phải đã chọn (422 PRODUCTS_NOT_CHOSEN),
   * dự án → QUOTING.
   */
  @Roles('CUSTOMER')
  @Post('design-versions/:id/approval')
  @HttpCode(HttpStatus.OK)
  async approve(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<DesignVersionDetailResponseDto> {
    return DesignVersionDetailResponseDto.fromDetail(
      await this.designProducts.approve(id, actor),
    );
  }

  /**
   * Khách (dự án PRODUCT_SELECTION hoặc QUOTING) chọn một bản mặt bằng LAYOUT_2D bất kỳ (bản cũ SUPERSEDED hoặc chính
   * bản APPROVED) để quay lại bước 2D, kèm lý do (`reason`, 1–1000 ký tự). Mở lại tính 1 lượt sửa Major của giai đoạn
   * 2D. Trả bản LAYOUT_2D mới (200): chép từ bản được chọn (MAJOR, nhãn v{N+1}), SUBMITTED, kèm comment gốc ghi lý do
   * (RESOLVED, `systemKind = REOPEN_REASON`: bản ghi, không chặn duyệt): khách duyệt được ngay; muốn sửa thêm thì thêm
   * comment thường. Lead vẫn upload bản sửa MINOR / MAJOR như thường. Bản 2D đã duyệt và mọi bản RENDER_3D → SUPERSEDED; dự án
   * → IN_DESIGN; đợt thanh toán mặt bằng giữ nguyên.
   * Dự án QUOTING (cùng transaction): báo giá mới nhất SENT / DRAFT → CHANGES_REQUESTED (bị hủy), dự án → PRODUCT_SELECTION
   * rồi → IN_DESIGN như trên; báo giá đã ACCEPTED → 422, không đổi gì.
   * Email Lead và Staff phụ trách (đi từ QUOTING: thêm "Báo giá hiện tại đã bị hủy").
   * 404 DESIGN_VERSION_NOT_FOUND; 403 NOT_PROJECT_CUSTOMER; 422 INVALID_DESIGN_VERSION (không phải LAYOUT_2D) |
   * PROJECT_NOT_REOPENABLE (dự án không ở PRODUCT_SELECTION / QUOTING) | QUOTATION_ALREADY_ACCEPTED |
   * REVISION_LIMIT_REACHED (hết lượt Major của giai đoạn 2D, `details.reason` = `LAYOUT_REOPEN`; không đổi gì) |
   * INVALID_DESIGN_VERSION_STATUS_TRANSITION (bản 2D đang chờ duyệt).
   */
  @Roles('CUSTOMER')
  @Post('design-versions/:id/layout-reopening')
  @HttpCode(HttpStatus.OK)
  async reopenLayout(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ReopenLayoutDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<DesignVersionDetailResponseDto> {
    return DesignVersionDetailResponseDto.fromDetail(
      await this.designLayoutReopen.reopen(id, actor, dto.reason),
    );
  }

  // ---------- Concept (Core 2) ----------

  /**
   * Lead tạo concept DRAFT (multipart `files` 1–10 ảnh PNG/JPEG ≤ 20 MB, `title`, `description?`) khi dự án IN_DESIGN
   * và chưa có concept được chọn. Sai ảnh → 422 INVALID_CONCEPT_IMAGE; số ảnh ngoài 1–10 → 422 CONCEPT_IMAGE_LIMIT.
   */
  @Roles('DESIGNER')
  @Post('projects/:projectId/concepts')
  @UseInterceptors(
    MultiFileUpload(
      { files: MAX_CONCEPT_IMAGES },
      MAX_CONCEPT_IMAGE_BYTES,
      () => invalidConceptImage(),
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(CONCEPT_BODY)
  async createConcept(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body() dto: CreateConceptDto,
    @UploadedFiles() uploaded: UploadedFileFields | undefined,
    @CurrentUser() actor: AuthUser,
  ): Promise<ConceptResponseDto> {
    return ConceptResponseDto.from(
      await this.designConcepts.create(
        projectId,
        actor,
        { title: dto.title, description: dto.description ?? null },
        uploaded?.files ?? [],
      ),
    );
  }

  /** Concept của dự án kèm ảnh (`url` tải ảnh); Customer chỉ thấy concept đã nộp / đã chọn. */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('projects/:projectId/concepts')
  async listConcepts(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ConceptResponseDto[]> {
    const concepts = await this.designConcepts.list(projectId, actor);
    return concepts.map((c) => ConceptResponseDto.from(c));
  }

  /** Lead sửa tên / mô tả concept (DRAFT | SUBMITTED, chưa có concept được chọn). Version khác concept → 422 VERSION_NOT_EDITABLE. */
  @Roles('DESIGNER')
  @Patch('design-versions/:id')
  async updateConcept(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateConceptDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ConceptResponseDto> {
    return ConceptResponseDto.from(
      await this.designConcepts.update(id, actor, {
        title: dto.title,
        description: dto.description,
      }),
    );
  }

  /** Lead thêm ảnh cho concept (tổng ≤ 10). Xóa ảnh: `DELETE /design-assets/:id`. */
  @Roles('DESIGNER')
  @Post('design-versions/:id/concept-images')
  @UseInterceptors(
    MultiFileUpload(
      { files: MAX_CONCEPT_IMAGES },
      MAX_CONCEPT_IMAGE_BYTES,
      () => invalidConceptImage(),
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(CONCEPT_IMAGES_BODY)
  async addConceptImages(
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFiles() uploaded: UploadedFileFields | undefined,
    @CurrentUser() actor: AuthUser,
  ): Promise<ConceptResponseDto> {
    return ConceptResponseDto.from(
      await this.designConcepts.addImages(id, actor, uploaded?.files ?? []),
    );
  }

  /**
   * Lead nộp concept: DRAFT → SUBMITTED (tối đa 5 concept chờ chọn → 422 CONCEPT_LIMIT_REACHED). Bản Layout / Products
   * được nộp ngay khi tạo → 422 INVALID_DESIGN_VERSION_STATUS_TRANSITION.
   */
  @Roles('DESIGNER')
  @Post('design-versions/:id/submission')
  @HttpCode(HttpStatus.OK)
  async submitConcept(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<ConceptResponseDto> {
    return ConceptResponseDto.from(await this.designConcepts.submit(id, actor));
  }

  // ---------- Chọn sản phẩm (Core 4), Compare ----------

  /**
   * Designer lưu chỉnh sửa trên bản RENDER_3D hiện tại thành version mới: đổi mẫu cùng danh mục (`selections`),
   * thuộc tính (`overrides`), `chooseAllRemaining`. Sai danh mục → 422 PRODUCT_CATEGORY_MISMATCH.
   * `addressedCommentIds` (comment gốc OPEN đang hiện ở bản đang sửa, kể cả chuyển từ bản trước) → ADDRESSED ở version mới;
   * id sai → 400 INVALID_ADDRESSED_COMMENTS. Comment Member đánh dấu trong các nháp được gộp cũng → ADDRESSED (id không
   * còn hợp lệ thì bỏ qua). `revisionType`: lần lưu đầu từ bản do hệ thống tạo (`awaitingDesigner`) bỏ qua giá trị
   * gửi lên, luôn MINOR (không tính Major, kể cả gộp nháp có thay đổi vị trí); các lần sau bắt buộc (422
   * REVISION_TYPE_REQUIRED), kể cả gộp nháp có thay đổi vị trí: Lead chọn MINOR / MAJOR như khi upload (MAJOR hết lượt
   * → 422 REVISION_LIMIT_REACHED).
   * Lead không sửa trực tiếp món trong phòng đang giao cho Member → 403 ROOM_ASSIGNED_TO_MEMBER (`details.roomIds`);
   * thay đổi đến từ `roomDraftIds` vẫn gộp. Một món vừa trong nháp đang gộp vừa được Lead sửa → 409 ROOM_DRAFT_CONFLICT.
   * `chooseAllRemaining` bỏ qua món trong phòng đang giao cho Member, trả các phòng đó ở `skippedRoomIds`.
   * Bản RENDER_3D (mỗi lần lưu là gửi khách duyệt) khi khách chưa trả đợt mặt bằng → 422 PREVIOUS_MILESTONE_UNPAID.
   * v24: tổng món đã chọn + phí thiết kế vượt hạn mức ngân sách → cần `overBudgetReason` (thiếu → 422
   * OVER_BUDGET_REASON_REQUIRED, `details { total, limit, overBy, overPercent }`), vượt > 30% → 422 OVER_BUDGET_LIMIT.
   */
  @Roles('DESIGNER')
  @Post('design-versions/:id/edits')
  async saveEdit(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SaveDesignEditDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<SavedEditResponseDto> {
    return SavedEditResponseDto.fromSaved(
      await this.designProducts.saveEdit(id, actor, {
        title: dto.title,
        description: dto.description ?? null,
        revisionType: dto.revisionType ?? null,
        selections: (dto.selections ?? []).map((sel) => ({
          elementId: sel.elementId,
          productId: sel.productId,
          recommendationId: sel.recommendationId ?? null,
        })),
        overrides: dto.overrides ?? [],
        chooseAllRemaining: dto.chooseAllRemaining ?? false,
        addressedCommentIds: dto.addressedCommentIds ?? [],
        roomDraftIds: dto.roomDraftIds ?? [],
        overBudgetReason: dto.overBudgetReason ?? null,
      }),
    );
  }

  // ---------- Nháp theo phòng ----------

  /**
   * Lead thấy mọi nháp của version, Member chỉ thấy nháp của mình; kèm `droppedChanges`. Mỗi thay đổi đổi sản phẩm và
   * mỗi dòng `droppedChanges` có `product` (sản phẩm ngừng bán vẫn trả, `available: false`).
   */
  @Roles('DESIGNER')
  @Get('design-versions/:id/room-drafts')
  async listRoomDrafts(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<RoomDraftListResponseDto> {
    return RoomDraftListResponseDto.from(
      await this.designRooms.listDrafts(id, actor),
    );
  }

  /**
   * Người được giao phòng lưu (thay toàn bộ) nháp của phòng, về DRAFT. Món ngoài phòng / phòng không được giao → 403
   * ROOM_NOT_ASSIGNED. Version không phải bản mới nhất → 409 VERSION_NOT_CURRENT.
   */
  @Roles('DESIGNER')
  @Put('design-versions/:id/room-drafts/:roomId')
  async saveRoomDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('roomId', new ParseUUIDPipe()) roomId: string,
    @Body() dto: SaveRoomDraftDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<RoomDraftResponseDto> {
    return RoomDraftResponseDto.from(
      await this.designRooms.saveDraft(id, roomId, actor, {
        selections: dto.selections ?? [],
        overrides: dto.overrides ?? [],
        addressedCommentIds: dto.addressedCommentIds ?? [],
      }),
    );
  }

  /**
   * Member (hoặc Lead với phòng Lead tự giữ) upload file DXF đã sửa phòng của mình trong AutoCAD (multipart `file`,
   * `floorId` bắt buộc khi version nhiều tầng). Không tạo version: thay đổi đồ (thêm / xóa / dời theo handle) nằm trong
   * phòng được giao vào nháp từng phòng (`layoutChanges`, về DRAFT); phần còn lại ở `ignored` kèm lý do.
   * Không có phòng được giao → 403 ROOM_NOT_ASSIGNED; không phải bản mới nhất → 409 VERSION_NOT_CURRENT;
   * file không phải DXF → 400. Chỉ ở bước mặt bằng (dự án IN_DESIGN): dự án PRODUCT_SELECTION → 422
   * LAYOUT_LOCKED_IN_PRODUCTS (bước 3D chỉ đổi mẫu trên web). Tường / cửa đổi (sai số 1 mm) → `ignored`
   * `STRUCTURE_LEAD_ONLY` (tường, cửa theo khảo sát).
   */
  @Roles('DESIGNER')
  @Post('design-versions/:id/room-drafts/uploads')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    SingleFileUpload('file', MAX_DXF_BYTES, () => invalidDxfFile('file')),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        floorId: { type: 'string', format: 'uuid' },
      },
    },
  })
  async uploadRoomDrafts(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RoomDraftUploadDto,
    @UploadedFile(requiredFile()) file: UploadedFileData,
    @CurrentUser() actor: AuthUser,
  ): Promise<RoomDraftUploadResponseDto> {
    return RoomDraftUploadResponseDto.from(
      await this.designRoomUploads.uploadToDrafts(id, actor, file, dto.floorId),
    );
  }

  /**
   * File DXF của một tầng để Member sửa phòng được giao (`floorId`, bắt buộc khi version nhiều tầng): giữ nguyên tường,
   * cửa, cửa sổ, chữ của cả tầng; bỏ đồ (INSERT ở layer FURNITURE / LIGHTING / WALL-ITEM) thuộc phòng không được giao
   * và đồ chưa thuộc phòng nào. Handle các món còn lại giữ nguyên: sửa xong upload lại qua
   * `POST /design-versions/:id/room-drafts/uploads`, các món bị bỏ không tính là xóa (không vào `ignored`).
   * Lead nhận cả tầng, không lọc. Tên file `layout-{nhãn}[-t{tầng}]-phong-cua-toi.dxf`.
   * 400 `floorId` (thiếu khi nhiều tầng / tầng không có bản vẽ); 403 ROOM_NOT_ASSIGNED (Member chưa được giao phòng);
   * 404 DESIGN_VERSION_NOT_FOUND | DESIGN_FILE_NOT_FOUND; 422 CONCEPT_NOT_SUPPORTED.
   */
  @Roles('DESIGNER')
  @Get('design-versions/:id/room-file')
  @ApiProduces('application/dxf')
  async downloadRoomFile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: DesignFileQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.designRoomUploads.downloadRoomFile(
      id,
      actor,
      query.floorId,
    );
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `attachment; filename="${file.fileName}"`,
    });
  }

  /** File DXF gốc Member upload lần gần nhất cho nháp của phòng (Lead, chủ nháp). */
  @Roles('DESIGNER')
  @Get('design-versions/:id/room-drafts/:roomId/upload-file')
  @ApiProduces('application/dxf')
  async downloadRoomDraftFile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('roomId', new ParseUUIDPipe()) roomId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.designRoomUploads.downloadSourceFile(
      id,
      roomId,
      actor,
    );
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `attachment; filename="${encodeURIComponent(file.fileName)}"`,
    });
  }

  /** Chủ nháp đánh dấu READY để Lead gộp. Chưa có nháp → 404; nháp rỗng → 422 ROOM_DRAFT_EMPTY. */
  @Roles('DESIGNER')
  @Patch('design-versions/:id/room-drafts/:roomId')
  async markRoomDraftReady(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('roomId', new ParseUUIDPipe()) roomId: string,
    @Body() _dto: UpdateRoomDraftStatusDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<RoomDraftResponseDto> {
    return RoomDraftResponseDto.from(
      await this.designRooms.markDraftReady(id, roomId, actor),
    );
  }

  /**
   * Bỏ nháp của phòng (đổi mẫu + thay đổi vị trí từ DXF), vd khi hết lượt Major không gộp được nháp DXF. Chủ nháp hoặc
   * Lead; người khác → 403 ROOM_NOT_ASSIGNED. Chưa có nháp → 404 ROOM_DRAFT_NOT_FOUND; không phải bản mới nhất → 409
   * VERSION_NOT_CURRENT. File DXF Member upload không còn nháp nào giữ thì bị xóa.
   */
  @Roles('DESIGNER')
  @Delete('design-versions/:id/room-drafts/:roomId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deleteRoomDraft(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('roomId', new ParseUUIDPipe()) roomId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<void> {
    await this.designRoomUploads.deleteDraft(id, roomId, actor);
  }

  /**
   * So 2 version cùng dự án, cùng giai đoạn: món thêm / xóa / dời / đổi mẫu / đổi thuộc tính (ghép theo tầng + handle),
   * tường / cửa theo tầng, chênh lệch tổng tiền. `floorId`: chỉ so tầng đó.
   */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('design-versions/:id/comparison')
  async compare(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ComparisonQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<VersionComparisonResponseDto> {
    return VersionComparisonResponseDto.from(
      await this.designProducts.compare(id, query.with, actor, query.floorId),
    );
  }

  /**
   * v24: bảng khối lượng & dự toán của bản Layout / Products (người xem được version): theo tầng → phòng (diện tích sàn,
   * chu vi, diện tích tường trừ cửa, số cửa) → từng món (kích thước, số lượng, sản phẩm, giá chốt; món chưa chọn ước tính
   * theo giá trung vị danh mục), so với hạn mức ngân sách. `?format=csv`: tải file CSV.
   */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('design-versions/:id/quantities')
  @ApiProduces('application/json', 'text/csv')
  async quantities(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: QuantitiesQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<VersionQuantitiesResponseDto | StreamableFile> {
    if (query.format === 'csv') {
      const file = await this.designQuantities.downloadCsv(id, actor);
      return new StreamableFile(file.data, {
        type: file.contentType,
        length: file.data.length,
        disposition: `attachment; filename="${file.fileName}"`,
      });
    }
    return VersionQuantitiesResponseDto.from(
      await this.designQuantities.getQuantities(id, actor),
    );
  }

  /**
   * Sản phẩm đang bán cùng danh mục với món (mọi supplier): đúng phong cách dự án trước, rồi rẻ trước; kèm kết quả so kích thước.
   * Customer: đợt LAYOUT_2D chưa PAID → 422 PREVIOUS_MILESTONE_UNPAID (đợt không có / CANCELLED → không chặn).
   */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('design-elements/:id/product-options')
  async productOptions(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ProductOptionsQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<ProductOptionPageResponseDto> {
    return ProductOptionPageResponseDto.from(
      await this.designProducts.productOptions(id, actor, {
        page: query.page,
        limit: query.limit,
      }),
    );
  }

  /** Model 3D (.glb) của sản phẩm đang chọn cho món, hoặc của một lựa chọn (`productId`); quyền theo dự án. */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('design-elements/:id/model-3d')
  @ApiProduces('model/gltf-binary')
  async downloadModel3d(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ElementModelQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    return inlineFile(
      await this.designProducts.downloadProductFile(
        id,
        actor,
        'model-3d',
        query.productId,
      ),
    );
  }

  /** Ảnh sản phẩm đang chọn cho món, hoặc của một lựa chọn (`productId`); quyền theo dự án. */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('design-elements/:id/thumbnail')
  @ApiProduces('image/png', 'image/jpeg', 'image/webp')
  async downloadThumbnail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ElementModelQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    return inlineFile(
      await this.designProducts.downloadProductFile(
        id,
        actor,
        'thumbnail',
        query.productId,
      ),
    );
  }

  // ---------- Comment ----------

  /** Comment của version + comment chưa RESOLVED của các bản trước (kèm món ở version này, tìm theo floorId + dxfHandle). */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('design-versions/:id/comments')
  async listComments(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<CommentListResponseDto> {
    return CommentListResponseDto.from(
      await this.designComments.listComments(id, actor),
    );
  }

  /**
   * Comment theo món (`designElementId`), chỗ trống (`pinPosition` + `floorId` khi version nhiều tầng), chung;
   * hoặc trả lời (`parentCommentId`). Comment theo món không gửi `pinPosition` → lấy vị trí món.
   * `proposedProductId`: chỉ khách đề xuất đổi mẫu (comment gốc theo món, bản RENDER_3D, sản phẩm đang bán cùng danh
   * mục), sai / vai khác gửi → 422 INVALID_PROPOSED_PRODUCT; response có `proposedProduct`.
   */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF')
  @Post('design-versions/:id/comments')
  async createComment(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CreateCommentDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<CommentResponseDto> {
    const result = await this.designComments.createComment(id, actor, {
      content: dto.content,
      floorId: dto.floorId,
      designElementId: dto.designElementId,
      pinPosition: dto.pinPosition,
      parentCommentId: dto.parentCommentId,
      proposedProductId: dto.proposedProductId,
    });
    return CommentResponseDto.fromThread(result.threads[0], result.labels);
  }

  /**
   * Đổi trạng thái comment gốc: `ADDRESS` (Designer, ở bản hiện tại; `addressedInVersionId` bỏ trống = bản hiện tại, bản khác → 422 INVALID_ADDRESSED_VERSION), `ACCEPT` / `REOPEN` (khách;
   * REOPEN kèm `reply`). Sai chuyển trạng thái → 422 INVALID_COMMENT_STATUS_TRANSITION.
   * `?viewVersionId=`: trả thread nhìn từ version đó (vd bản đang xem mới hơn bản của comment); khác dự án / giai đoạn
   * hoặc cũ hơn version của comment → 400 INVALID_VIEW_VERSION.
   */
  @Roles('CUSTOMER', 'DESIGNER')
  @Patch('comments/:id/status')
  async changeCommentStatus(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCommentStatusDto,
    @Query() query: CommentStatusQueryDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<CommentResponseDto> {
    const result = await this.designComments.changeCommentStatus(
      id,
      actor,
      {
        action: dto.action,
        addressedInVersionId: dto.addressedInVersionId,
        reply: dto.reply,
      },
      query.viewVersionId,
    );
    return CommentResponseDto.fromThread(result.threads[0], result.labels);
  }
}

function inlineFile(file: ProductFile): StreamableFile {
  return new StreamableFile(file.data, {
    type: file.contentType,
    length: file.data.length,
    disposition: `inline; filename="${file.fileName}"`,
  });
}
