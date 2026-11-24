import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
  RequestValidationError,
} from '../../common/errors/index.js';
import {
  handoverChangesRequestedEmail,
  handoverSubmittedEmail,
} from '../../common/mail-templates/handover.template.js';
import type { MailContent } from '../../common/mail-templates/mail-layout.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import {
  IMAGE_PREVIEW_RENDERER,
  type ImagePreviewRenderer,
} from '../../common/ports/image-preview-renderer.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import { detectImageType } from '../../common/upload/image-type.js';
import {
  normalizeUploadedFileName,
  type UploadedFileData,
} from '../../common/upload/single-file-upload.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { Contract } from '../contracts/entities/contract.entity.js';
import type { PaymentMilestone } from '../contracts/entities/payment-milestone.entity.js';
import { ContractsService } from '../contracts/contracts.service.js';
import { DesignConceptsService } from '../designs/design-concepts.service.js';
import { DesignsService } from '../designs/designs.service.js';
import {
  type DesignAsset,
  HANDOVER_ASSET_TYPES,
  type HandoverAssetType,
} from '../designs/entities/design-asset.entity.js';
import type { DesignVersion } from '../designs/entities/design-version.entity.js';
import type { RevisionRequest } from '../designs/entities/revision-request.entity.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import type { Quotation } from './entities/quotation.entity.js';
import { QuotationsRepository } from './quotations.repository.js';

const MB = 1024 * 1024;

/** Giới hạn mỗi loại file hồ sơ: dung lượng một file và số file tối đa trong hồ sơ của version. */
export const HANDOVER_ASSET_LIMITS: Readonly<
  Record<HandoverAssetType, { maxBytes: number; maxFiles: number }>
> = {
  RENDER_IMAGE: { maxBytes: 20 * MB, maxFiles: 30 },
  MODEL_3D: { maxBytes: 100 * MB, maxFiles: 10 },
  DOCUMENT: { maxBytes: 20 * MB, maxFiles: 20 },
};
/** Số file tối đa mỗi lần upload; dung lượng multer cho phép = file lớn nhất (glb). */
export const MAX_HANDOVER_FILES_PER_UPLOAD = 10;
export const MAX_HANDOVER_UPLOAD_BYTES =
  HANDOVER_ASSET_LIMITS.MODEL_3D.maxBytes;

const ALLOWED_FILES: Readonly<Record<HandoverAssetType, string>> = {
  RENDER_IMAGE: '.png, .jpg',
  MODEL_3D: '.glb',
  DOCUMENT: '.pdf, .csv, .xlsx',
};

/** Ảnh xem trước: cạnh dài tối đa (px). */
export const HANDOVER_PREVIEW_MAX_EDGE = 1280;

const PDF_SIGNATURE = Buffer.from('%PDF-', 'ascii');
const ZIP_SIGNATURE = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const GLB_SIGNATURE = Buffer.from('glTF', 'ascii');
/** Giờ Việt Nam (UTC+7) để hiển thị hạn duyệt trong email. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;

/** Trạng thái bàn giao, suy ra từ đợt FINAL_PACKAGE và `revision_requests` (không có cột riêng). */
export const HANDOVER_STATUSES = [
  'NOT_SUBMITTED',
  'SUBMITTED',
  'CHANGES_REQUESTED',
  'APPROVED',
] as const;
export type HandoverStatus = (typeof HANDOVER_STATUSES)[number];

export interface HandoverDetail {
  version: DesignVersion;
  quotation: Quotation;
  milestone: PaymentMilestone;
  status: HandoverStatus;
  /** Yêu cầu sửa hồ sơ gần nhất còn OPEN (khi CHANGES_REQUESTED). */
  latestRevisionRequest: RevisionRequest | null;
  assets: DesignAsset[];
}

export interface HandoverFile {
  data: Buffer;
  contentType: string;
  fileName: string;
}

/** Ngữ cảnh bàn giao của một version (đã kiểm tra quyền xem). */
interface HandoverState {
  version: DesignVersion;
  project: Project;
  quotation: Quotation;
  milestone: PaymentMilestone;
  contract: Contract;
  status: HandoverStatus;
  /** Yêu cầu sửa hồ sơ OPEN (tạo sau khi báo giá ACCEPTED), cũ trước. */
  openRequests: RevisionRequest[];
}

/** Dùng cả ở interceptor upload (multer chặn file vượt giới hạn). */
export function invalidAssetFile(
  message = 'File hồ sơ không đúng định dạng hoặc vượt dung lượng cho phép',
  assetType?: HandoverAssetType,
): BusinessRuleError {
  return new BusinessRuleError('INVALID_ASSET_FILE', message, {
    allowed: assetType ? ALLOWED_FILES[assetType] : ALLOWED_FILES,
    maxBytes: assetType
      ? HANDOVER_ASSET_LIMITS[assetType].maxBytes
      : MAX_HANDOVER_UPLOAD_BYTES,
  });
}

/**
 * Duyệt bản cuối và bàn giao (Core 5, DB_CONTEXT §4.5 bảng giai đoạn, §6 quy tắc 8, 13), tách khỏi `QuotationsService`
 * vì service đó gần 600 dòng. Đặt ở module quotations vì cần biết báo giá ACCEPTED (designs không gọi được quotations).
 * - Version bàn giao = bản RENDER_3D đã duyệt mà báo giá ACCEPTED trỏ tới; dự án QUOTING.
 * - Lead upload / xóa file hồ sơ (`design_assets` của version, `floor_id` null) rồi nộp (≥ 1 ảnh render):
 *   đợt FINAL_PACKAGE có `review_deadline`. Khách yêu cầu sửa hồ sơ (lý do ở `revision_requests`, không tạo version,
 *   không tính lượt sửa) hoặc duyệt: đợt INVOICED. Đợt cuối PAID → khách tải được DXF + hồ sơ, dự án COMPLETED
 *   (`ContractsService.markMilestonePaid`). Lead chỉ nộp hồ sơ khi đợt RENDER_3D đã PAID.
 * - Trạng thái suy ra: APPROVED (đợt đã duyệt version này) → SUBMITTED (`review_deadline` có giá trị) →
 *   CHANGES_REQUESTED (có yêu cầu sửa OPEN tạo sau khi báo giá ACCEPTED) → NOT_SUBMITTED.
 */
@Injectable()
export class HandoverService {
  private readonly logger = new Logger(HandoverService.name);

  constructor(
    private readonly quotations: QuotationsRepository,
    private readonly designs: DesignsService,
    private readonly concepts: DesignConceptsService,
    private readonly contracts: ContractsService,
    private readonly projects: ProjectsService,
    private readonly users: UsersService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(IMAGE_PREVIEW_RENDERER)
    private readonly previews: ImagePreviewRenderer,
  ) {}

  // ---------- Đọc ----------

  /**
   * Hồ sơ bàn giao của version kèm trạng thái (ai xem được dự án).
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `QUOTATION_NOT_ACCEPTED` | `FINAL_MILESTONE_NOT_FOUND`
   */
  async getHandover(
    versionId: string,
    actor: AuthUser,
  ): Promise<HandoverDetail> {
    return this.detailOf(await this.loadState(versionId, actor));
  }

  /**
   * Tải một file hồ sơ: Lead, Member, Staff phụ trách, Admin luôn được; Customer chỉ sau khi duyệt bản cuối và trả
   * đợt FINAL_PACKAGE.
   * @throws NotFoundError `DESIGN_ASSET_NOT_FOUND` | `DESIGN_FILE_NOT_FOUND`
   * @throws ForbiddenError `DOWNLOAD_FORBIDDEN` (`details.reason`: `NOT_APPROVED` | `PAYMENT_REQUIRED`)
   */
  async downloadAsset(assetId: string, actor: AuthUser): Promise<HandoverFile> {
    // Route `/design-assets/:id` dùng chung: ảnh concept do `DesignConceptsService` xử lý (quyền như xem concept).
    if (await this.concepts.isConceptImage(assetId)) {
      return this.concepts.downloadImage(assetId, actor);
    }
    const asset = await this.getHandoverAssetOrThrow(assetId);
    const state = await this.loadStateOfAsset(asset, actor);
    if (actor.role === 'CUSTOMER') {
      if (state.status !== 'APPROVED') {
        throw new ForbiddenError(
          'DOWNLOAD_FORBIDDEN',
          'Khách hàng tải được hồ sơ bàn giao sau khi duyệt bản cuối',
          {
            designAssetId: asset.id,
            handoverStatus: state.status,
            reason: 'NOT_APPROVED',
          },
        );
      }
      if (!state.milestone.isPaid()) {
        throw new ForbiddenError(
          'DOWNLOAD_FORBIDDEN',
          'Thanh toán đợt bàn giao để tải hồ sơ',
          {
            designAssetId: asset.id,
            handoverStatus: state.status,
            reason: 'PAYMENT_REQUIRED',
            milestoneStatus: state.milestone.status,
          },
        );
      }
    }
    const data = await this.designs.readAssetFile(asset);
    if (!data) {
      throw new NotFoundError(
        'DESIGN_FILE_NOT_FOUND',
        'File hồ sơ không còn trên kho lưu trữ',
        { designAssetId: asset.id },
      );
    }
    return { data, contentType: asset.mimeType, fileName: asset.fileName };
  }

  /**
   * Xem trước một file hồ sơ (không phải bản gốc tải về): RENDER_IMAGE → JPEG thu nhỏ (cạnh dài ≤ 1280 px) có
   * watermark `PREVIEW · <mã dự án>`; MODEL_3D → file .glb gốc (bên gọi trả `inline`); DOCUMENT → 404.
   * Ai xem được: Lead, Member, Staff phụ trách, Admin luôn được; Customer khi hồ sơ SUBMITTED | APPROVED (không cần
   * đợt FINAL_PACKAGE PAID). Ảnh concept (route `/design-assets/:id` dùng chung) → ảnh gốc, cùng quyền xem concept.
   * @throws NotFoundError `DESIGN_ASSET_NOT_FOUND` | `DESIGN_FILE_NOT_FOUND` | `PREVIEW_NOT_AVAILABLE`
   * @throws ForbiddenError `DOWNLOAD_FORBIDDEN` (`details.reason`: `NOT_SUBMITTED`)
   */
  async previewAsset(assetId: string, actor: AuthUser): Promise<HandoverFile> {
    if (await this.concepts.isConceptImage(assetId)) {
      return this.concepts.downloadImage(assetId, actor);
    }
    const asset = await this.getHandoverAssetOrThrow(assetId);
    const state = await this.loadStateOfAsset(asset, actor);
    if (asset.assetType === 'DOCUMENT') {
      throw new NotFoundError(
        'PREVIEW_NOT_AVAILABLE',
        'File tài liệu không có bản xem trước',
        { designAssetId: asset.id, assetType: asset.assetType },
      );
    }
    if (
      actor.role === 'CUSTOMER' &&
      state.status !== 'SUBMITTED' &&
      state.status !== 'APPROVED'
    ) {
      throw new ForbiddenError(
        'DOWNLOAD_FORBIDDEN',
        'Khách hàng xem trước được hồ sơ sau khi Lead nộp',
        {
          designAssetId: asset.id,
          handoverStatus: state.status,
          reason: 'NOT_SUBMITTED',
        },
      );
    }
    const data = await this.designs.readAssetFile(asset);
    if (!data) {
      throw new NotFoundError(
        'DESIGN_FILE_NOT_FOUND',
        'File hồ sơ không còn trên kho lưu trữ',
        { designAssetId: asset.id },
      );
    }
    if (asset.assetType === 'MODEL_3D') {
      return { data, contentType: asset.mimeType, fileName: asset.fileName };
    }
    const preview = await this.previews.renderWatermarkedPreview(data, {
      maxEdge: HANDOVER_PREVIEW_MAX_EDGE,
      watermark: `PREVIEW · ${state.project.code}`,
    });
    const base = asset.fileName.replace(/\.[^.]*$/, '') || 'preview';
    return {
      data: preview,
      contentType: 'image/jpeg',
      fileName: `${base}-preview.jpg`,
    };
  }

  // ---------- Lead ----------

  /**
   * Lead thêm file hồ sơ cùng một loại (`assetType`) khi chưa nộp hoặc khách đang yêu cầu sửa. Khách phải trả đợt
   * RENDER_3D trước (không có đợt / CANCELLED → không chặn); kiểm trước khi lưu file. Xóa file không bị chặn.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `INVALID_HANDOVER_STATUS` | `PREVIOUS_MILESTONE_UNPAID` | `INVALID_ASSET_FILE` |
   *   `HANDOVER_ASSET_LIMIT_REACHED`
   * @throws RequestValidationError `files` (không gửi file)
   */
  async uploadAssets(
    versionId: string,
    actor: AuthUser,
    assetType: HandoverAssetType,
    files: readonly UploadedFileData[],
  ): Promise<HandoverDetail> {
    const state = await this.loadState(versionId, actor);
    this.designs.assertProjectDesigner(state.project, actor);
    this.assertEditable(state);
    await this.contracts.assertStagePaid(state.project.id, 'RENDER_3D');
    if (files.length === 0) {
      throw new RequestValidationError([
        { field: 'files', errors: ['Cần chọn ít nhất một file'] },
      ]);
    }
    const prepared = files.map((f) => this.prepareFile(assetType, f));
    const limit = HANDOVER_ASSET_LIMITS[assetType].maxFiles;
    const existing = (await this.designs.listHandoverAssets(versionId)).filter(
      (a) => a.assetType === assetType,
    ).length;
    if (existing + prepared.length > limit) {
      throw new BusinessRuleError(
        'HANDOVER_ASSET_LIMIT_REACHED',
        `Hồ sơ chỉ có tối đa ${limit} file loại ${assetType}`,
        { assetType, limit, existing, uploading: prepared.length },
      );
    }

    const assets = prepared.map((p) => {
      const id = randomUUID();
      return {
        id,
        projectId: state.project.id,
        floorId: null,
        assetType,
        fileKey: `projects/${state.project.id}/handover/${versionId}/${id}.${p.ext}`,
        fileName: p.fileName,
        mimeType: p.contentType,
        sizeBytes: String(p.data.length),
        uploadedById: actor.id,
        data: p.data,
      };
    });
    // Lưu file ngoài transaction → ghi DB → lỗi thì xóa các file vừa lưu (ARCHITECTURE §5).
    const saved: string[] = [];
    try {
      for (const a of assets) {
        await this.storage.save(a.fileKey, a.data, a.mimeType);
        saved.push(a.fileKey);
      }
      await this.uow.run(() =>
        this.designs.addVersionAssets(
          versionId,
          assets.map(({ data: _data, ...a }) => a),
        ),
      );
    } catch (error) {
      for (const key of saved) await this.deleteFileQuietly(key);
      throw error;
    }
    return this.getHandover(versionId, actor);
  }

  /**
   * Lead xóa một file hồ sơ khi chưa nộp hoặc khách đang yêu cầu sửa. File bản vẽ (DRAWING_2D) và file không thuộc
   * hồ sơ bàn giao → 404.
   * @throws NotFoundError `DESIGN_ASSET_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `INVALID_HANDOVER_STATUS`
   */
  async deleteAsset(assetId: string, actor: AuthUser): Promise<void> {
    if (await this.concepts.isConceptImage(assetId)) {
      return this.concepts.deleteImage(assetId, actor);
    }
    const asset = await this.getHandoverAssetOrThrow(assetId);
    const state = await this.loadStateOfAsset(asset, actor);
    this.designs.assertProjectDesigner(state.project, actor);
    this.assertEditable(state);
    await this.designs.removeAsset(asset.id);
    await this.deleteFileQuietly(asset.fileKey);
  }

  /**
   * Lead nộp hồ sơ: cần ≥ 1 ảnh render; đợt FINAL_PACKAGE `review_deadline = now + review_window_days`, yêu cầu sửa
   * hồ sơ đang mở → RESOLVED. Commit xong email khách.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * Khách phải trả đợt RENDER_3D trước (không có đợt / CANCELLED → không chặn).
   * @throws BusinessRuleError `INVALID_HANDOVER_STATUS` | `PREVIOUS_MILESTONE_UNPAID` | `HANDOVER_INCOMPLETE`
   */
  async submit(versionId: string, actor: AuthUser): Promise<HandoverDetail> {
    const state = await this.loadState(versionId, actor);
    this.designs.assertProjectDesigner(state.project, actor);
    this.assertEditable(state);
    await this.contracts.assertStagePaid(state.project.id, 'RENDER_3D');
    const assets = await this.designs.listHandoverAssets(versionId);
    if (!assets.some((a) => a.assetType === 'RENDER_IMAGE')) {
      throw new BusinessRuleError(
        'HANDOVER_INCOMPLETE',
        'Hồ sơ bàn giao cần ít nhất một ảnh render',
        { required: 'RENDER_IMAGE' },
      );
    }
    const now = this.clock.now();
    const { milestone } = await this.uow.run(async () => {
      const reviewed = await this.contracts.startStageReview(
        state.project.id,
        'FINAL_PACKAGE',
        now,
      );
      await this.designs.resolveRevisions(state.openRequests, versionId, now);
      return reviewed;
    });

    const customer = await this.users.findById(state.project.customerId);
    if (customer) {
      await this.sendQuietly(
        customer,
        handoverSubmittedEmail({
          fullName: customer.fullName,
          projectTitle: state.project.title,
          assetCount: assets.length,
          reviewDeadline: this.formatVnDateTime(milestone.reviewDeadline!),
        }),
      );
    }
    return this.getHandover(versionId, actor);
  }

  // ---------- Customer ----------

  /**
   * Khách duyệt bản cuối: đợt FINAL_PACKAGE ghi `approved_version_id`, `approved_at`, PENDING → INVOICED.
   * Commit xong email yêu cầu thanh toán đợt cuối.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_HANDOVER_STATUS`
   */
  async approve(versionId: string, actor: AuthUser): Promise<HandoverDetail> {
    const state = await this.loadState(versionId, actor);
    this.designs.assertProjectCustomer(state.project, actor);
    this.assertSubmitted(state);
    const now = this.clock.now();
    const released = await this.uow.run(() =>
      this.contracts.approveStageMilestone(
        state.project.id,
        'FINAL_PACKAGE',
        versionId,
        now,
      ),
    );
    if (!released) throw this.invalidStatus(state, 'APPROVED');
    await this.contracts.notifyMilestoneInvoiced(state.project, released);
    return this.getHandover(versionId, actor);
  }

  /**
   * Job tự duyệt bản cuối (quy tắc 8): hồ sơ đã nộp (đợt FINAL_PACKAGE PENDING có `review_deadline`) quá hạn mà khách
   * chưa duyệt / chưa yêu cầu sửa → đợt INVOICED với bản bàn giao, `auto_approved = true`. Commit xong email yêu cầu
   * thanh toán đợt cuối. Lỗi nghiệp vụ (bên gọi bỏ hạn duyệt và báo Staff):
   * @throws BusinessRuleError `QUOTATION_NOT_ACCEPTED` | `INVALID_HANDOVER_STATUS` | `STAGE_MILESTONE_NOT_FOUND`
   */
  async autoApprove(projectId: string): Promise<void> {
    const project = await this.projects.getProjectOrThrow(projectId);
    const quotation = await this.quotations.findAcceptedByProject(projectId);
    if (!quotation) {
      throw new BusinessRuleError(
        'QUOTATION_NOT_ACCEPTED',
        'Dự án chưa có báo giá được chấp nhận (bản bàn giao)',
        { projectId },
      );
    }
    if (project.status !== 'QUOTING') {
      throw new BusinessRuleError(
        'INVALID_HANDOVER_STATUS',
        'Dự án không còn ở giai đoạn bàn giao',
        { projectId, projectStatus: project.status },
      );
    }
    const now = this.clock.now();
    const released = await this.uow.run(() =>
      this.contracts.approveStageMilestone(
        projectId,
        'FINAL_PACKAGE',
        quotation.designVersionId,
        now,
        true,
      ),
    );
    if (!released) {
      throw new BusinessRuleError(
        'INVALID_HANDOVER_STATUS',
        'Đợt thanh toán bàn giao đã được phát hành',
        { projectId },
      );
    }
    await this.contracts.notifyMilestoneInvoiced(project, released);
  }

  /**
   * Khách yêu cầu sửa hồ sơ kèm lý do: ghi `revision_requests` OPEN, bỏ `review_deadline`. Không tạo version, không
   * tính lượt sửa (giới hạn đếm theo version MAJOR), không đổi báo giá. Commit xong email Lead.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_HANDOVER_STATUS`
   */
  async requestChanges(
    versionId: string,
    reason: string,
    actor: AuthUser,
  ): Promise<HandoverDetail> {
    const state = await this.loadState(versionId, actor);
    this.designs.assertProjectCustomer(state.project, actor);
    this.assertSubmitted(state);
    await this.uow.run(async () => {
      await this.contracts.clearStageReview(state.project.id, 'FINAL_PACKAGE');
      await this.designs.recordRevisionRequest(versionId, actor.id, reason);
    });

    const [lead, customer] = await Promise.all([
      state.project.designerId
        ? this.users.findById(state.project.designerId)
        : Promise.resolve(null),
      this.users.findById(state.project.customerId),
    ]);
    if (lead) {
      await this.sendQuietly(
        lead,
        handoverChangesRequestedEmail({
          fullName: lead.fullName,
          projectTitle: state.project.title,
          customerName: customer?.fullName ?? '',
          reason,
        }),
      );
    }
    return this.getHandover(versionId, actor);
  }

  // ---------- Private ----------

  /**
   * Version bàn giao: xem được dự án, có báo giá ACCEPTED trỏ tới version, hợp đồng có đợt FINAL_PACKAGE.
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `QUOTATION_NOT_ACCEPTED` | `FINAL_MILESTONE_NOT_FOUND`
   */
  private async loadState(
    versionId: string,
    actor: AuthUser,
  ): Promise<HandoverState> {
    const { version, project } = await this.designs.getAccessibleVersion(
      versionId,
      actor,
    );
    const quotation = await this.quotations.findAcceptedByVersion(version.id);
    if (!quotation?.acceptedAt) {
      throw new BusinessRuleError(
        'QUOTATION_NOT_ACCEPTED',
        'Bàn giao chỉ bắt đầu khi khách đã chấp nhận báo giá của bản thiết kế này',
        { designVersionId: version.id },
      );
    }
    const final = await this.contracts.findStageMilestone(
      project.id,
      'FINAL_PACKAGE',
    );
    if (!final) {
      throw new BusinessRuleError(
        'FINAL_MILESTONE_NOT_FOUND',
        'Hợp đồng của dự án chưa có đợt thanh toán bàn giao (FINAL_PACKAGE)',
        { projectId: project.id },
      );
    }
    const { milestone, contract } = final;
    const openRequests = await this.designs.findOpenRevisionsSince(
      version.id,
      quotation.acceptedAt,
    );
    const status: HandoverStatus = milestone.isApprovedFor(version.id)
      ? 'APPROVED'
      : milestone.reviewDeadline
        ? 'SUBMITTED'
        : openRequests.length > 0
          ? 'CHANGES_REQUESTED'
          : 'NOT_SUBMITTED';
    return {
      version,
      project,
      quotation,
      milestone,
      contract,
      status,
      openRequests,
    };
  }

  /** Như `loadState` cho version của asset; không xem được → 404 asset (không lộ asset tồn tại). */
  private async loadStateOfAsset(
    asset: DesignAsset,
    actor: AuthUser,
  ): Promise<HandoverState> {
    try {
      return await this.loadState(asset.designVersionId!, actor);
    } catch (error) {
      if (error instanceof NotFoundError) throw this.assetNotFound(asset.id);
      throw error;
    }
  }

  /**
   * Chỉ file hồ sơ bàn giao (RENDER_IMAGE | MODEL_3D | DOCUMENT có `design_version_id`); loại khác, nhất là DXF
   * của version (DRAWING_2D), → 404. Dùng chung cho tải và xóa, kiểm tra trước quyền và trạng thái.
   * @throws NotFoundError `DESIGN_ASSET_NOT_FOUND`
   */
  private async getHandoverAssetOrThrow(id: string): Promise<DesignAsset> {
    const asset = await this.designs.findAsset(id);
    if (
      !asset ||
      asset.designVersionId === null ||
      !(HANDOVER_ASSET_TYPES as readonly string[]).includes(asset.assetType)
    ) {
      throw this.assetNotFound(id);
    }
    return asset;
  }

  /** Lead chỉ sửa hồ sơ khi dự án QUOTING, đợt còn PENDING, chưa nộp hoặc khách yêu cầu sửa. */
  private assertEditable(state: HandoverState): void {
    if (
      state.project.status !== 'QUOTING' ||
      state.milestone.status !== 'PENDING' ||
      (state.status !== 'NOT_SUBMITTED' && state.status !== 'CHANGES_REQUESTED')
    ) {
      throw this.invalidStatus(state, 'NOT_SUBMITTED | CHANGES_REQUESTED');
    }
  }

  /** Khách chỉ duyệt / yêu cầu sửa hồ sơ đã nộp (dự án QUOTING). */
  private assertSubmitted(state: HandoverState): void {
    if (state.project.status !== 'QUOTING' || state.status !== 'SUBMITTED') {
      throw this.invalidStatus(state, 'SUBMITTED');
    }
  }

  private invalidStatus(
    state: HandoverState,
    expected: string,
  ): BusinessRuleError {
    return new BusinessRuleError(
      'INVALID_HANDOVER_STATUS',
      'Thao tác không hợp lệ với trạng thái bàn giao hiện tại',
      {
        handoverStatus: state.status,
        expected,
        projectStatus: state.project.status,
        milestoneStatus: state.milestone.status,
      },
    );
  }

  /** Kiểm tra định dạng theo magic bytes / đuôi file và dung lượng của loại. @throws BusinessRuleError `INVALID_ASSET_FILE` */
  private prepareFile(
    assetType: HandoverAssetType,
    file: UploadedFileData,
  ): { data: Buffer; ext: string; contentType: string; fileName: string } {
    const data = file.buffer;
    const fileName = normalizeUploadedFileName(file.originalname, 'file');
    const invalid = () =>
      invalidAssetFile(
        `File "${fileName}" không hợp lệ cho loại ${assetType} (chấp nhận ${ALLOWED_FILES[assetType]}, tối đa ${HANDOVER_ASSET_LIMITS[assetType].maxBytes / MB} MB)`,
        assetType,
      );
    if (
      data.length === 0 ||
      data.length > HANDOVER_ASSET_LIMITS[assetType].maxBytes
    ) {
      throw invalid();
    }
    const ext = fileName.toLowerCase().split('.').pop() ?? '';
    const startsWith = (sig: Buffer) =>
      data.subarray(0, sig.length).equals(sig);

    switch (assetType) {
      case 'RENDER_IMAGE': {
        const image = detectImageType(data);
        if (!image || image.ext === 'webp') throw invalid();
        return {
          data,
          ext: image.ext,
          contentType: image.contentType,
          fileName,
        };
      }
      case 'MODEL_3D':
        if (ext !== 'glb' || !startsWith(GLB_SIGNATURE)) throw invalid();
        return { data, ext, contentType: 'model/gltf-binary', fileName };
      case 'DOCUMENT':
        if (ext === 'pdf' && startsWith(PDF_SIGNATURE)) {
          return { data, ext, contentType: 'application/pdf', fileName };
        }
        if (ext === 'xlsx' && startsWith(ZIP_SIGNATURE)) {
          return {
            data,
            ext,
            contentType:
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            fileName,
          };
        }
        if (ext === 'csv' && this.isUtf8Text(data)) {
          return {
            data,
            ext,
            contentType: 'text/csv; charset=utf-8',
            fileName,
          };
        }
        throw invalid();
    }
  }

  /** UTF-8 hợp lệ, không có byte NUL (loại file nhị phân đổi đuôi .csv). */
  private isUtf8Text(data: Buffer): boolean {
    if (data.includes(0)) return false;
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(data);
      return true;
    } catch {
      return false;
    }
  }

  private async detailOf(state: HandoverState): Promise<HandoverDetail> {
    return {
      version: state.version,
      quotation: state.quotation,
      milestone: state.milestone,
      status: state.status,
      latestRevisionRequest:
        state.status === 'CHANGES_REQUESTED'
          ? (state.openRequests.at(-1) ?? null)
          : null,
      assets: await this.designs.listHandoverAssets(state.version.id),
    };
  }

  private assetNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'DESIGN_ASSET_NOT_FOUND',
      'Không tìm thấy file hồ sơ bàn giao',
      { designAssetId: id },
    );
  }

  /** `dd/MM/yyyy HH:mm` theo giờ Việt Nam. */
  private formatVnDateTime(date: Date): string {
    const iso = new Date(date.getTime() + VN_OFFSET_MS).toISOString();
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)}`;
  }

  /** Xóa file trên FileStorage, lỗi chỉ ghi log (file mồ côi không ảnh hưởng dữ liệu). */
  private async deleteFileQuietly(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(
        `Không xóa được file ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** Email thông báo: lỗi chỉ ghi log, không làm hỏng thao tác đã commit. */
  private async sendQuietly(to: User, mail: MailContent): Promise<void> {
    try {
      await this.mailer.send({ to: to.email, ...mail });
    } catch (error) {
      this.logger.error(
        `Không gửi được email "${mail.subject}" cho user ${to.id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
