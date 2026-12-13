import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../common/errors/index.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import { detectImageType } from '../../common/upload/image-type.js';
import {
  normalizeUploadedFileName,
  type UploadedFileData,
} from '../../common/upload/single-file-upload.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectNotificationsService } from '../projects/project-notifications.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import {
  DesignVersionsRepository,
  type NewVersionAsset,
} from './design-versions.repository.js';
import { DesignsService } from './designs.service.js';
import type {
  DesignAsset,
  DesignAssetType,
} from './entities/design-asset.entity.js';
import { DesignVersion } from './entities/design-version.entity.js';

const MB = 1024 * 1024;
export const MAX_CONCEPT_IMAGE_BYTES = 20 * MB;
export const MAX_CONCEPT_IMAGES = 10;
/** Số concept đang chờ khách chọn (SUBMITTED) tối đa cùng lúc. */
export const MAX_SUBMITTED_CONCEPTS = 5;
/** Ảnh Lead upload tay; ảnh AI sinh sau này là `AI_VISUALIZATION`. */
const CONCEPT_IMAGE_TYPES: readonly DesignAssetType[] = [
  'RENDER_IMAGE',
  'AI_VISUALIZATION',
];

export interface ConceptInput {
  title: string;
  description: string | null;
}

export interface ConceptDetail {
  version: DesignVersion;
  /** Cũ trước. */
  images: DesignAsset[];
}

export interface ConceptImageFile {
  data: Buffer;
  contentType: string;
  fileName: string;
}

/** Dùng cả ở interceptor upload (multer chặn file vượt giới hạn). */
export function invalidConceptImage(fileName?: string): BusinessRuleError {
  return new BusinessRuleError(
    'INVALID_CONCEPT_IMAGE',
    `${fileName ? `File "${fileName}"` : 'Ảnh concept'} phải là PNG hoặc JPEG, tối đa 20 MB`,
    {
      allowedTypes: ['image/png', 'image/jpeg'],
      maxBytes: MAX_CONCEPT_IMAGE_BYTES,
    },
  );
}

/**
 * Concept (Core 2, DB_CONTEXT §4.5 `CONCEPT`, §6 quy tắc 5): Lead tạo concept bằng ảnh upload tay (chưa có AI), khách chọn 1
 * rồi mới làm mặt bằng. Tách khỏi `DesignsService` (đã vượt ~600 dòng) vì là một nhóm use case riêng.
 * - Mỗi concept là một version `CONCEPT` (`UPLOAD`, `revision_type` null, `source_generation_id` null), ảnh ở
 *   `design_assets` `RENDER_IMAGE` (1–10 ảnh PNG / JPEG ≤ 20 MB).
 * - Lead tạo / sửa / nộp khi dự án IN_DESIGN và chưa có concept APPROVED. DRAFT: khách không thấy; nộp → SUBMITTED
 *   (tối đa 5 concept SUBMITTED cùng lúc).
 * - Khách chọn qua `POST /design-versions/:id/approval` (`DesignProductsService.approve` gọi `approve`): concept đó
 *   APPROVED, concept khác giữ nguyên; không có đợt thanh toán. Bản LAYOUT_2D đầu tiên lấy concept đó làm cha.
 */
@Injectable()
export class DesignConceptsService {
  private readonly logger = new Logger(DesignConceptsService.name);

  constructor(
    private readonly versions: DesignVersionsRepository,
    private readonly designs: DesignsService,
    private readonly projects: ProjectsService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    private readonly notifications: ProjectNotificationsService,
  ) {}

  // ---------- Đọc ----------

  /** Concept của dự án theo `version_no`; Customer không thấy bản DRAFT. @throws NotFoundError `PROJECT_NOT_FOUND` */
  async list(projectId: string, actor: AuthUser): Promise<ConceptDetail[]> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    const concepts = (
      await this.versions.findByStage(project.id, 'CONCEPT')
    ).filter((c) => actor.role !== 'CUSTOMER' || c.isVisibleToCustomer());
    return Promise.all(concepts.map((c) => this.detailOf(c)));
  }

  /** Asset là ảnh của một concept (route `/design-assets/:id` dùng chung với hồ sơ bàn giao). */
  async isConceptImage(assetId: string): Promise<boolean> {
    return (await this.findConceptImage(assetId)) !== null;
  }

  /**
   * Tải ảnh concept: cùng quyền xem concept (Customer không tải được ảnh của bản DRAFT).
   * @throws NotFoundError `DESIGN_ASSET_NOT_FOUND` | `DESIGN_FILE_NOT_FOUND`
   */
  async downloadImage(
    assetId: string,
    actor: AuthUser,
  ): Promise<ConceptImageFile> {
    const { asset } = await this.getAccessibleImage(assetId, actor);
    const data = await this.storage.read(asset.fileKey);
    if (!data) {
      throw new NotFoundError(
        'DESIGN_FILE_NOT_FOUND',
        'Ảnh concept không còn trên kho lưu trữ',
        { designAssetId: asset.id },
      );
    }
    return { data, contentType: asset.mimeType, fileName: asset.fileName };
  }

  // ---------- Lead ----------

  /**
   * Lead tạo concept DRAFT kèm 1–10 ảnh.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `PROJECT_NOT_IN_DESIGN` | `STAGE_ALREADY_APPROVED` | `INVALID_CONCEPT_IMAGE` | `CONCEPT_IMAGE_LIMIT`
   * @throws ConflictError `DESIGN_VERSION_CONFLICT`
   */
  async create(
    projectId: string,
    actor: AuthUser,
    input: ConceptInput,
    files: readonly UploadedFileData[],
  ): Promise<ConceptDetail> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    this.designs.assertProjectDesigner(project, actor);
    this.assertInDesign(project);
    this.designs.assertStageOpen(
      await this.versions.findByStage(project.id, 'CONCEPT'),
    );
    this.assertImageCount(files.length);
    const versionId = randomUUID();
    const images = this.prepareImages(project, versionId, actor, files);

    await this.withStoredImages(images, async (assets) => {
      await this.uow.run(async () => {
        const stage = await this.versions.findByStageForUpdate(
          project.id,
          'CONCEPT',
        );
        this.designs.assertStageOpen(stage);
        const saved = await this.versions.createWithContent(
          Object.assign(new DesignVersion(), {
            id: versionId,
            projectId: project.id,
            milestoneId: null,
            parentVersionId: null,
            versionType: 'CONCEPT',
            versionNo: (stage.at(-1)?.versionNo ?? 0) + 1,
            revisionType: null,
            sourceType: 'UPLOAD',
            sceneJson: null,
            title: input.title,
            description: input.description,
            status: 'DRAFT',
            sourceGenerationId: null,
            createdById: actor.id,
            submittedAt: null,
            approvedAt: null,
          } satisfies Partial<DesignVersion>),
          [],
          assets,
        );
        if (!saved) {
          throw new ConflictError(
            'DESIGN_VERSION_CONFLICT',
            'Có version khác vừa được tạo cùng lúc, vui lòng thử lại',
          );
        }
      });
    });
    return this.detailOf(await this.getConceptOrThrow(versionId));
  }

  /**
   * Lead sửa tên / mô tả concept (DRAFT | SUBMITTED, chưa có concept APPROVED). Version không phải concept → 422.
   * @throws BusinessRuleError `VERSION_NOT_EDITABLE` | `PROJECT_NOT_IN_DESIGN` | `STAGE_ALREADY_APPROVED`
   */
  async update(
    versionId: string,
    actor: AuthUser,
    patch: Partial<ConceptInput>,
  ): Promise<ConceptDetail> {
    const { version } = await this.getEditableConcept(versionId, actor);
    if (patch.title !== undefined) version.title = patch.title;
    if (patch.description !== undefined) {
      version.description = patch.description;
    }
    await this.versions.saveTexts(version);
    return this.detailOf(version);
  }

  /**
   * Lead thêm ảnh (tổng ≤ 10).
   * @throws BusinessRuleError `VERSION_NOT_EDITABLE` | `INVALID_CONCEPT_IMAGE` | `CONCEPT_IMAGE_LIMIT`
   */
  async addImages(
    versionId: string,
    actor: AuthUser,
    files: readonly UploadedFileData[],
  ): Promise<ConceptDetail> {
    const { version, project } = await this.getEditableConcept(
      versionId,
      actor,
    );
    const existing = await this.imagesOf(version.id);
    this.assertImageCount(existing.length + files.length, files.length);
    const images = this.prepareImages(project, version.id, actor, files);
    await this.withStoredImages(images, (assets) =>
      this.uow.run(() =>
        this.versions.insertAssets(
          assets.map((a) => ({
            ...a,
            id: randomUUID(),
            designVersionId: version.id,
          })),
        ),
      ),
    );
    return this.detailOf(version);
  }

  /**
   * Lead xóa một ảnh concept (không xóa ảnh cuối cùng). Gọi từ `DELETE /design-assets/:id`.
   * @throws NotFoundError `DESIGN_ASSET_NOT_FOUND`
   * @throws BusinessRuleError `VERSION_NOT_EDITABLE` | `CONCEPT_IMAGE_LIMIT`
   */
  async deleteImage(assetId: string, actor: AuthUser): Promise<void> {
    const { asset, version } = await this.getAccessibleImage(assetId, actor);
    await this.getEditableConcept(version.id, actor);
    const images = await this.imagesOf(version.id);
    if (images.length <= 1) {
      throw new BusinessRuleError(
        'CONCEPT_IMAGE_LIMIT',
        'Concept cần ít nhất 1 ảnh: thêm ảnh khác trước khi xóa ảnh này',
        { min: 1, max: MAX_CONCEPT_IMAGES, current: images.length },
      );
    }
    await this.versions.deleteAsset(asset.id);
    await this.deleteFileQuietly(asset.fileKey);
  }

  /**
   * Lead nộp concept: DRAFT → SUBMITTED (tối đa 5 concept SUBMITTED cùng lúc), commit xong email khách.
   * Version không phải concept / không ở DRAFT → 422.
   * @throws BusinessRuleError `INVALID_DESIGN_VERSION_STATUS_TRANSITION` | `PROJECT_NOT_IN_DESIGN`
   *   | `STAGE_ALREADY_APPROVED` | `CONCEPT_LIMIT_REACHED`
   */
  async submit(versionId: string, actor: AuthUser): Promise<ConceptDetail> {
    const { version, project } = await this.designs.getAccessibleVersion(
      versionId,
      actor,
    );
    this.designs.assertProjectDesigner(project, actor);
    // Layout / Products được nộp ngay khi tạo: entity ném INVALID_DESIGN_VERSION_STATUS_TRANSITION.
    if (version.versionType !== 'CONCEPT') version.submit(this.clock.now());
    this.assertInDesign(project);
    await this.uow.run(async () => {
      const stage = await this.versions.findByStageForUpdate(
        project.id,
        'CONCEPT',
      );
      this.designs.assertStageOpen(stage);
      const submitted = stage.filter((v) => v.status === 'SUBMITTED');
      if (submitted.length >= MAX_SUBMITTED_CONCEPTS) {
        throw new BusinessRuleError(
          'CONCEPT_LIMIT_REACHED',
          `Đã có ${MAX_SUBMITTED_CONCEPTS} concept chờ khách chọn`,
          { max: MAX_SUBMITTED_CONCEPTS },
        );
      }
      const target = stage.find((v) => v.id === version.id) ?? version;
      target.submit(this.clock.now());
      await this.versions.saveSubmission(target);
    });
    await this.notifications.notifyCustomer(project, {
      headline: 'Có concept thiết kế mới chờ bạn chọn',
      next: 'Vui lòng đăng nhập hệ thống, mở dự án để xem và chọn một concept.',
    });
    return this.detailOf(await this.getConceptOrThrow(versionId));
  }

  // ---------- Customer (qua DesignProductsService.approve) ----------

  /**
   * Khách chọn concept: SUBMITTED → APPROVED; concept khác giữ nguyên trạng thái (giao diện hiện "Không chọn").
   * Commit xong email Lead.
   * Bên gọi đã kiểm tra khách hàng của dự án.
   * @throws BusinessRuleError `PROJECT_NOT_IN_DESIGN` | `STAGE_ALREADY_APPROVED` | `INVALID_DESIGN_VERSION_STATUS_TRANSITION`
   */
  async approve(version: DesignVersion, project: Project): Promise<void> {
    this.assertInDesign(project);
    await this.uow.run(async () => {
      const stage = await this.versions.findByStageForUpdate(
        project.id,
        'CONCEPT',
      );
      this.designs.assertStageOpen(stage);
      const target = stage.find((v) => v.id === version.id) ?? version;
      if (target.status !== 'SUBMITTED') {
        throw new BusinessRuleError(
          'INVALID_DESIGN_VERSION_STATUS_TRANSITION',
          'Chỉ chọn được concept đã nộp',
          { from: target.status, to: 'APPROVED' },
        );
      }
      target.approve(this.clock.now());
      await this.versions.saveStatuses([target]);
    });
    await this.notifications.notifyLead(project, {
      headline: 'Khách hàng đã chọn concept',
      next: 'Bạn có thể upload bản mặt bằng 2D đầu tiên.',
    });
  }

  // ---------- Private ----------

  private async detailOf(version: DesignVersion): Promise<ConceptDetail> {
    return { version, images: await this.imagesOf(version.id) };
  }

  private imagesOf(versionId: string): Promise<DesignAsset[]> {
    return this.versions.findAssetsByVersion(versionId, CONCEPT_IMAGE_TYPES);
  }

  private async getConceptOrThrow(id: string): Promise<DesignVersion> {
    const version = await this.versions.findById(id);
    if (!version) {
      throw new NotFoundError(
        'DESIGN_VERSION_NOT_FOUND',
        'Không tìm thấy version thiết kế',
        { designVersionId: id },
      );
    }
    return version;
  }

  /**
   * Concept Lead sửa được: là concept, Lead, dự án IN_DESIGN, DRAFT | SUBMITTED, chưa có concept APPROVED.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `VERSION_NOT_EDITABLE` | `PROJECT_NOT_IN_DESIGN` | `STAGE_ALREADY_APPROVED`
   */
  private async getEditableConcept(
    versionId: string,
    actor: AuthUser,
  ): Promise<{ version: DesignVersion; project: Project }> {
    const { version, project } = await this.designs.getAccessibleVersion(
      versionId,
      actor,
    );
    if (version.versionType !== 'CONCEPT') {
      throw new BusinessRuleError(
        'VERSION_NOT_EDITABLE',
        'Chỉ sửa được tên / mô tả / ảnh của concept',
        { versionType: version.versionType },
      );
    }
    this.designs.assertProjectDesigner(project, actor);
    this.assertInDesign(project);
    this.designs.assertStageOpen(
      await this.versions.findByStage(project.id, 'CONCEPT'),
    );
    if (version.status !== 'DRAFT' && version.status !== 'SUBMITTED') {
      throw new BusinessRuleError(
        'VERSION_NOT_EDITABLE',
        'Concept không còn sửa được',
        { status: version.status },
      );
    }
    return { version, project };
  }

  /** Ảnh của concept, không xem được concept → 404 asset. @throws NotFoundError `DESIGN_ASSET_NOT_FOUND` */
  private async getAccessibleImage(
    assetId: string,
    actor: AuthUser,
  ): Promise<{ asset: DesignAsset; version: DesignVersion }> {
    const found = await this.findConceptImage(assetId);
    if (!found) throw this.assetNotFound(assetId);
    try {
      await this.designs.getAccessibleVersion(found.version.id, actor);
    } catch (error) {
      if (error instanceof NotFoundError) throw this.assetNotFound(assetId);
      throw error;
    }
    return found;
  }

  private async findConceptImage(
    assetId: string,
  ): Promise<{ asset: DesignAsset; version: DesignVersion } | null> {
    const asset = await this.versions.findAssetById(assetId);
    if (!asset?.designVersionId) return null;
    if (!CONCEPT_IMAGE_TYPES.includes(asset.assetType)) return null;
    const version = await this.versions.findById(asset.designVersionId);
    return version?.versionType === 'CONCEPT' ? { asset, version } : null;
  }

  /** @throws BusinessRuleError `PROJECT_NOT_IN_DESIGN` */
  private assertInDesign(project: Project): void {
    if (project.status !== 'IN_DESIGN') {
      throw new BusinessRuleError(
        'PROJECT_NOT_IN_DESIGN',
        'Chỉ làm concept khi dự án đang ở giai đoạn thiết kế',
        { status: project.status },
      );
    }
  }

  /** @throws BusinessRuleError `CONCEPT_IMAGE_LIMIT` (tổng số ảnh ngoài 1–10, hoặc không gửi ảnh) */
  private assertImageCount(total: number, uploading = total): void {
    if (uploading < 1 || total > MAX_CONCEPT_IMAGES) {
      throw new BusinessRuleError(
        'CONCEPT_IMAGE_LIMIT',
        `Mỗi concept có 1–${MAX_CONCEPT_IMAGES} ảnh`,
        { min: 1, max: MAX_CONCEPT_IMAGES, total, uploading },
      );
    }
  }

  /** Kiểm tra PNG / JPEG theo magic bytes (không nhận WebP) và dung lượng. @throws BusinessRuleError `INVALID_CONCEPT_IMAGE` */
  private prepareImages(
    project: Project,
    versionId: string,
    actor: AuthUser,
    files: readonly UploadedFileData[],
  ): (NewVersionAsset & { data: Buffer })[] {
    return files.map((file) => {
      const fileName = normalizeUploadedFileName(file.originalname, 'concept');
      const image = detectImageType(file.buffer);
      if (
        !image ||
        image.ext === 'webp' ||
        file.buffer.length > MAX_CONCEPT_IMAGE_BYTES
      ) {
        throw invalidConceptImage(fileName);
      }
      return {
        projectId: project.id,
        floorId: null,
        assetType: 'RENDER_IMAGE' as const,
        fileKey: `projects/${project.id}/concepts/${versionId}/${randomUUID()}.${image.ext}`,
        fileName,
        mimeType: image.contentType,
        sizeBytes: String(file.buffer.length),
        uploadedById: actor.id,
        data: file.buffer,
      };
    });
  }

  /** Lưu file ngoài transaction → `write` ghi DB → lỗi thì xóa các file vừa lưu (ARCHITECTURE §5). */
  private async withStoredImages(
    images: readonly (NewVersionAsset & { data: Buffer })[],
    write: (assets: NewVersionAsset[]) => Promise<unknown>,
  ): Promise<void> {
    const saved: string[] = [];
    try {
      for (const image of images) {
        await this.storage.save(image.fileKey, image.data, image.mimeType);
        saved.push(image.fileKey);
      }
      await write(images.map(({ data: _data, ...asset }) => asset));
    } catch (error) {
      for (const key of saved) await this.deleteFileQuietly(key);
      throw error;
    }
  }

  private assetNotFound(id: string): NotFoundError {
    return new NotFoundError('DESIGN_ASSET_NOT_FOUND', 'Không tìm thấy ảnh', {
      designAssetId: id,
    });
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
}
