import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RequestValidationError,
} from '../../common/errors/index.js';
import type { CadScene } from '../../common/ports/cad-files.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ApartmentsService } from '../apartments/apartments.service.js';
import type { Floor } from '../apartments/entities/floor.entity.js';
import type { CostCategory } from '../catalog/entities/product-category.entity.js';
import { ContractsService } from '../contracts/contracts.service.js';
import type {
  Product,
  ProductUnit,
} from '../products/entities/product.entity.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectNotificationsService } from '../projects/project-notifications.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import {
  DesignVersionsRepository,
  type NewVersionAsset,
  type NewVersionElement,
} from './design-versions.repository.js';
import {
  type DesignAsset,
  HANDOVER_ASSET_TYPES,
} from './entities/design-asset.entity.js';
import { DesignElement } from './entities/design-element.entity.js';
import {
  DesignVersion,
  type DesignVersionType,
  DEFAULT_MAX_MAJOR_REVISIONS_PER_STAGE,
  type RevisionType,
} from './entities/design-version.entity.js';
import {
  ProductSelection,
  type SelectionData,
} from './entities/product-selection.entity.js';
import { RevisionRequest } from './entities/revision-request.entity.js';
import { RevisionRequestsRepository } from './revision-requests.repository.js';
import { CommentsRepository } from './comments.repository.js';
import { Comment } from './entities/comment.entity.js';

const DXF_CONTENT_TYPE = 'application/dxf';
const LAYOUT: DesignVersionType = 'LAYOUT_2D';
/** Chung cho upload Major và khách mở lại mặt bằng khi hết lượt Major. */
const REVISION_LIMIT_REACHED_MESSAGE =
  'Đã dùng hết lượt sửa Major của giai đoạn; chỉ còn sửa Minor hoặc khách duyệt';

export interface RevisionLimit {
  limit: number;
  used: number;
  remaining: number;
}

export interface StageVersions {
  versions: DesignVersion[];
  labels: Map<string, string>;
  revisionLimit: RevisionLimit;
  /** Bản RENDER_3D do hệ thống tạo, Lead chưa lưu lần nào (khách chưa duyệt được); không có → `null`. */
  awaitingDesignerId: string | null;
  /** Các tầng của căn nhà (xếp theo `level`): mỗi version chỉ có các tầng nằm trong `scene_json` của nó. */
  floors: Floor[];
}

/** Một tầng có bản vẽ trong version: thông tin tầng + scene đọc từ DXF của tầng đó. */
export interface VersionFloor {
  floor: Floor;
  scene: CadScene;
}

export interface VersionDetail {
  version: DesignVersion;
  label: string;
  /** Xếp theo `level`. */
  floors: VersionFloor[];
  /** Kèm danh mục và sản phẩm đã chọn. */
  elements: DesignElement[];
  /** RENDER_3D: tổng tạm tính các món đã chọn (VND); bản khác `null`. */
  provisionalTotal: string | null;
  /** RENDER_3D: số món chưa chọn mẫu (kể cả món "Chưa xác định"); bản khác `null`. */
  unchosenCount: number | null;
  /** Bản RENDER_3D do hệ thống tạo, Lead chưa lưu lần nào: khách chưa duyệt được (`DesignVersion.isAwaitingDesigner`). */
  awaitingDesigner: boolean;
}

/** Một món đã chọn sản phẩm, đủ để dựng dòng báo giá (snapshot). */
export interface QuotableSelection {
  selectionId: string;
  productId: string;
  productName: string;
  supplierId: string;
  unit: ProductUnit;
  /** NUMERIC(12,2) dạng string. */
  quantity: string;
  /** Giá lúc chọn (quy tắc 9), NUMERIC(15,2) dạng string. */
  unitPriceSnapshot: string;
  /** Nhóm dự toán của danh mục sản phẩm; danh mục chưa gán nhóm → `null`. */
  costCategory: CostCategory | null;
}

export interface DesignFile {
  data: Buffer;
  contentType: string;
  fileName: string;
}

/**
 * Thiết kế & phiên bản (DB_CONTEXT §4.5, §6 quy tắc 5, 6, 7, 14): xem version (theo từng tầng), tải DXF của tầng,
 * khách yêu cầu sửa, và các kiểm tra / thao tác dùng chung của module. Module tách 4 service vì quá ~600 dòng:
 * upload DXF theo tầng ở `DesignUploadsService`; comment ở `DesignCommentsService`; duyệt giai đoạn,
 * chọn sản phẩm (Core 4), Compare ở `DesignProductsService`.
 * Quyền xem theo dự án qua `ProjectsService.getAccessibleProject` (người ngoài dự án → 404).
 * Concept (Core 2) ở `DesignConceptsService`. Chưa làm: xuất DXF.
 */
@Injectable()
export class DesignsService {
  private readonly logger = new Logger(DesignsService.name);
  /** Dự án chưa có hợp đồng đã cảnh báo: mỗi dự án một lần, không lặp log mỗi lần mở workspace. */
  private readonly warnedNoContract = new Set<string>();

  constructor(
    private readonly versions: DesignVersionsRepository,
    private readonly revisions: RevisionRequestsRepository,
    private readonly projects: ProjectsService,
    private readonly contracts: ContractsService,
    private readonly apartments: ApartmentsService,
    private readonly uow: UnitOfWork,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly comments: CommentsRepository,
    private readonly notifications: ProjectNotificationsService,
  ) {}

  /**
   * Ghi lý do yêu cầu sửa / đổi báo giá thành comment chung `CHANGE_REQUEST` (RESOLVED: bản ghi để Lead đọc trong tab
   * Comments, không chặn duyệt). Ghi thẳng qua repository vì version có thể đang khóa comment. Chạy trong transaction gọi.
   */
  private async noteChangeRequest(
    versionId: string,
    authorId: string,
    reason: string,
  ): Promise<void> {
    await this.comments.save(
      Object.assign(new Comment(), {
        designVersionId: versionId,
        designElementId: null,
        floorId: null,
        parentCommentId: null,
        authorId,
        content: reason,
        pinPosition: null,
        status: 'RESOLVED',
        addressedInVersionId: null,
        proposedProductId: null,
        systemKind: 'CHANGE_REQUEST',
      } satisfies Partial<Comment>),
    );
  }

  // ---------- Version ----------

  /** Version của một giai đoạn (mặc định mặt bằng 2D), kèm nhãn (v1, v1.1, v2) và số lượt Major còn lại. */
  async listVersions(
    projectId: string,
    actor: AuthUser,
    versionType: DesignVersionType = LAYOUT,
  ): Promise<StageVersions> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    const versions = await this.versions.findByStage(project.id, versionType);
    return {
      versions,
      labels: DesignVersion.labelsOf(versions),
      revisionLimit: await this.revisionLimitOf(project.id, versions),
      awaitingDesignerId:
        versions.find((v) => DesignVersion.isAwaitingDesigner(v, versions))
          ?.id ?? null,
      floors: project.apartmentId
        ? await this.apartments.getFloors(project.apartmentId)
        : [],
    };
  }

  /** @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND` */
  async getVersion(id: string, actor: AuthUser): Promise<VersionDetail> {
    const { version, project } = await this.getAccessibleVersion(id, actor);
    const stage = await this.versions.findByStage(
      version.projectId,
      version.versionType,
    );
    const elements = await this.versions.findElements(version.id);
    const products = version.versionType === 'RENDER_3D';
    return {
      version,
      // Concept không có Major / Minor: nhãn theo số thứ tự.
      label:
        version.versionType === 'CONCEPT'
          ? `Concept ${version.versionNo}`
          : (DesignVersion.labelsOf(stage).get(version.id) ?? ''),
      floors: this.versionFloors(
        version,
        await this.apartments.getFloors(project.requireApartmentId()),
      ),
      elements,
      provisionalTotal: products
        ? ProductSelection.totalOf(elements.map((e) => e.selection ?? null))
        : null,
      unchosenCount: products
        ? elements.filter((e) => DesignElement.isUnchosen(e)).length
        : null,
      awaitingDesigner: DesignVersion.isAwaitingDesigner(version, stage),
    };
  }

  /**
   * File DXF của một tầng trong version. Version một tầng: `floorId` không bắt buộc; nhiều tầng: bắt buộc.
   * Chỉ Lead và Admin tải được file bản vẽ cả tầng; Member dùng `room-file` (chỉ phòng được giao); Customer / Staff xem
   * qua scene và model 3D, chỉ tải được DXF bản bàn giao sau khi khách duyệt bản cuối và trả đợt bàn giao.
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND` | `DESIGN_FILE_NOT_FOUND`
   * @throws ForbiddenError `DOWNLOAD_FORBIDDEN` (Member: `USE_ROOM_FILE`; Customer, Staff: `NOT_APPROVED` | `PAYMENT_REQUIRED`)
   * @throws RequestValidationError `floorId` (version nhiều tầng mà không gửi)
   */
  async downloadFile(
    id: string,
    actor: AuthUser,
    floorId?: string,
  ): Promise<DesignFile> {
    // Kiểm quyền xem dự án trước (người ngoài dự án → 404), rồi mới chặn theo vai.
    const { version, label, floors } = await this.getVersion(id, actor);
    this.assertDrawingVersion(version);
    await this.assertCanDownloadDrawing(version, actor);
    const drawings = await this.versions.findDrawings(version.id);
    if (floorId === undefined && drawings.length > 1) {
      throw new RequestValidationError([
        {
          field: 'floorId',
          errors: ['Version có nhiều tầng: cần chọn tầng (floorId)'],
        },
      ]);
    }
    const asset =
      floorId === undefined
        ? (drawings[0] ?? null)
        : (drawings.find((d) => d.floorId === floorId) ?? null);
    const data = asset ? await this.storage.read(asset.fileKey) : null;
    if (!asset || !data) {
      throw new NotFoundError(
        'DESIGN_FILE_NOT_FOUND',
        'Version chưa có file bản vẽ của tầng này',
        { designVersionId: id, floorId: floorId ?? null },
      );
    }
    return {
      data,
      contentType: DXF_CONTENT_TYPE,
      fileName: layoutFileName({ version, label, floors }, asset.floorId),
    };
  }

  /**
   * Tên file DXF của tầng `floorId` trong version (`layout-{nhãn}[-t{tầng}]{tag}.dxf`), cùng cách đặt với
   * `downloadFile`. Kiểm quyền xem như `getVersion`.
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   */
  async drawingFileName(
    id: string,
    actor: AuthUser,
    floorId: string | null,
    tag = '',
  ): Promise<string> {
    return layoutFileName(await this.getVersion(id, actor), floorId, tag);
  }

  /**
   * Khách yêu cầu sửa bản hiện tại → `revision_requests` OPEN, version → REVISION_REQUESTED, bỏ `review_deadline` của
   * đợt giai đoạn (nếu có). Commit xong email Lead.
   * Hết lượt Major vẫn ghi được (Designer còn sửa Minor được); chỉ chặn upload Major.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * Bản RENDER_3D do hệ thống tạo mà Lead chưa lưu lần nào → chưa yêu cầu sửa được (comment vẫn viết được).
   * @throws BusinessRuleError `STAGE_ALREADY_APPROVED` | `VERSION_NOT_CURRENT` | `VERSION_NOT_SUBMITTED_BY_DESIGNER`
   */
  async requestRevision(
    versionId: string,
    actor: AuthUser,
    content: string,
  ): Promise<RevisionRequest> {
    const { version, project } = await this.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    this.assertProjectCustomer(project, actor);
    const request = await this.uow.run(async () => {
      const stage = await this.versions.findByStageForUpdate(
        version.projectId,
        version.versionType,
      );
      this.assertStageOpen(stage);
      const current = this.currentOf(stage, versionId);
      if (DesignVersion.isAwaitingDesigner(current, stage)) {
        throw notSubmittedByDesigner(current, 'yêu cầu sửa');
      }
      current.requestRevision();
      await this.versions.saveStatuses([current]);
      // Bản bị trả về để sửa: bỏ hạn duyệt của đợt giai đoạn (job tự duyệt không xét).
      await this.contracts.tryClearStageReview(
        version.projectId,
        stageMilestoneOf(version.versionType),
      );
      await this.noteChangeRequest(current.id, actor.id, content);
      return this.revisions.save(
        Object.assign(new RevisionRequest(), {
          designVersionId: current.id,
          requestedById: actor.id,
          content,
          status: 'OPEN',
          resolvedInVersionId: null,
          resolvedAt: null,
        } satisfies Partial<RevisionRequest>),
      );
    });
    const isLayout = version.versionType === 'LAYOUT_2D';
    await this.notifications.notifyLead(project, {
      headline: `Khách hàng yêu cầu sửa ${isLayout ? 'mặt bằng 2D' : 'bản chọn sản phẩm 3D'}`,
      quote: content,
      next: isLayout
        ? 'Vui lòng sửa theo góp ý rồi upload bản mặt bằng mới để khách duyệt lại.'
        : 'Vui lòng đổi sản phẩm theo góp ý rồi lưu bản mới để khách duyệt lại.',
    });
    return request;
  }

  // ---------- Dùng cho module quotations (không kiểm tra quyền, chạy trong transaction của bên gọi) ----------

  /**
   * Id các version RENDER_3D của vòng 3D hiện tại (`DesignVersion.currentRound`: từ bản 3D đầu mới nhất do hệ thống
   * tạo khi duyệt mặt bằng). Khách mở lại bản 2D rồi duyệt lại → vòng mới. Chưa có bản 3D → rỗng.
   */
  async currentRenderRoundVersionIds(projectId: string): Promise<string[]> {
    const stage = await this.versions.findByStage(projectId, 'RENDER_3D');
    return DesignVersion.currentRound(stage).map((v) => v.id);
  }

  /**
   * Quy tắc 7: `contracts.max_revisions_per_stage`; dự án chưa có hợp đồng (dữ liệu dev) → 3 + log cảnh báo (mỗi dự
   * án một lần). Dùng chung cho giới hạn sửa Major và giới hạn khách yêu cầu đổi báo giá.
   */
  async maxRevisionsPerStage(projectId: string): Promise<number> {
    const terms = await this.contracts.findTermsByProject(projectId);
    if (!terms && !this.warnedNoContract.has(projectId)) {
      this.warnedNoContract.add(projectId);
      this.logger.warn(
        `Dự án ${projectId} chưa có hợp đồng: giới hạn sửa Major tạm dùng ${DEFAULT_MAX_MAJOR_REVISIONS_PER_STAGE}`,
      );
    }
    return terms?.maxRevisionsPerStage ?? DEFAULT_MAX_MAJOR_REVISIONS_PER_STAGE;
  }

  /**
   * Món đã chọn sản phẩm của version: dữ liệu để chụp thành dòng báo giá. Cùng điều kiện với duyệt Products: sản phẩm
   * ngừng bán / supplier ngừng hợp tác → lỗi (listener chạy trong transaction duyệt, kể cả job tự duyệt → rollback).
   * @throws BusinessRuleError `PRODUCTS_UNAVAILABLE`
   */
  async findQuotableSelections(
    versionId: string,
  ): Promise<QuotableSelection[]> {
    const selections =
      await this.versions.findSelectionsWithProducts(versionId);
    const unavailable = unavailableSelections(
      selections.map((s) => ({
        elementId: s.designElementId,
        product: s.product ?? null,
      })),
    );
    if (unavailable) throw unavailable;
    return selections.map((s) => {
      const product = s.product!;
      return {
        selectionId: s.id,
        productId: product.id,
        productName: product.name,
        supplierId: product.supplierId,
        unit: product.unit,
        quantity: s.quantity,
        unitPriceSnapshot: s.unitPriceSnapshot,
        costCategory: product.category?.costCategory ?? null,
      };
    });
  }

  /**
   * Khách yêu cầu đổi báo giá: mở lại giai đoạn Products để Lead sửa tiếp như một vòng sửa thường, ghi `revision_requests`
   * (lý do, OPEN). Chạy trong transaction của bên gọi (module quotations), khóa các version RENDER_3D.
   * - Bản đã duyệt là bản mới nhất: APPROVED → REVISION_REQUESTED, yêu cầu sửa ghi trên chính bản đó.
   * - Bản đã duyệt là bản cũ (khách hết lượt sửa, chọn duyệt bản cũ, các bản sau SUPERSEDED): theo quy tắc 6 tạo version
   *   RENDER_3D mới chép từ bản đó (`EDIT`, `MINOR`: không tính lượt Major, không kiểm `REVISION_LIMIT_REACHED`; giữ
   *   món, lựa chọn kèm `unit_price_snapshot`, dùng lại file DXF), ở REVISION_REQUESTED, yêu cầu sửa ghi trên version
   *   mới. Bản đã duyệt APPROVED → REVISION_REQUESTED → SUPERSEDED (giai đoạn không còn bản APPROVED để Lead lưu tiếp).
   *   Nháp phòng còn nằm ở các bản SUPERSEDED không chuyển sang (như khi khách duyệt bản cũ).
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND`
   * @throws BusinessRuleError `INVALID_DESIGN_VERSION_STATUS_TRANSITION`
   * Trả về bản Lead sửa tiếp (chính bản đã duyệt hoặc bản chép).
   * @throws ConflictError `DESIGN_VERSION_CONFLICT`
   */
  async reopenApprovedRender(
    versionId: string,
    reason: string,
    actorId: string,
  ): Promise<DesignVersion> {
    const version = await this.getVersionOrThrow(versionId);
    const stage = await this.versions.findByStageForUpdate(
      version.projectId,
      version.versionType,
    );
    const target = stage.find((v) => v.id === versionId) ?? version;
    const latest = stage.at(-1) ?? target;
    target.reopen();
    let reopened = target;
    if (latest.id !== target.id) {
      target.supersede();
      reopened = await this.copyForReopen(
        target,
        latest,
        stage,
        (label) => `Reopened from ${label} for quotation changes`,
      );
      reopened.requestRevision();
    }
    await this.versions.saveStatuses(
      reopened === target ? [target] : [target, reopened],
    );
    await this.revisions.save(
      Object.assign(new RevisionRequest(), {
        designVersionId: reopened.id,
        requestedById: actorId,
        content: reason,
        status: 'OPEN',
        resolvedInVersionId: null,
        resolvedAt: null,
      } satisfies Partial<RevisionRequest>),
    );
    await this.noteChangeRequest(reopened.id, actorId, reason);
    return reopened;
  }

  /**
   * Khách ở bước chọn sản phẩm mở lại một bản LAYOUT_2D (bản cũ SUPERSEDED hoặc chính bản đã APPROVED) để quay về bước
   * mặt bằng. Chạy trong transaction của bên gọi (`DesignLayoutReopenService`, kiểm quyền / trạng thái dự án ở đó):
   * - khóa các version LAYOUT_2D rồi RENDER_3D của dự án;
   * - kiểm lượt Major của giai đoạn LAYOUT_2D (mở lại tính 1 lượt): hết lượt → `REVISION_LIMIT_REACHED`, không tạo gì;
   * - tạo bản LAYOUT_2D mới chép từ bản được chọn (`EDIT`, `MAJOR`: tính 1 lượt Major, nhãn v{N+1}; scene, món,
   *   file DXF), cha = bản được chọn, ở SUBMITTED: khách duyệt được ngay (không chờ Lead upload; comment lý do do bên
   *   gọi tạo ở RESOLVED nên không chặn duyệt), Lead vẫn upload bản sửa như thường;
   * - bản LAYOUT_2D đang APPROVED → SUPERSEDED; mọi bản RENDER_3D chưa SUPERSEDED → SUPERSEDED (nháp phòng ở các bản
   *   3D bỏ lại), bỏ hạn duyệt của đợt RENDER_3D (job tự duyệt không xét).
   * Đợt thanh toán LAYOUT_2D giữ nguyên (đã phát hành / đã trả: khách duyệt lại không phát hành lại).
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND`
   * @throws BusinessRuleError `INVALID_DESIGN_VERSION_STATUS_TRANSITION` (bản 2D đang chờ duyệt, không phải
   *   APPROVED / SUPERSEDED) | `REVISION_LIMIT_REACHED` (hết lượt Major của giai đoạn, `details.reason` = `LAYOUT_REOPEN`)
   * @throws ConflictError `DESIGN_VERSION_CONFLICT`
   */
  async reopenLayout(versionId: string): Promise<DesignVersion> {
    const version = await this.getVersionOrThrow(versionId);
    const layouts = await this.versions.findByStageForUpdate(
      version.projectId,
      LAYOUT,
    );
    const renders = await this.versions.findByStageForUpdate(
      version.projectId,
      'RENDER_3D',
    );
    const target = layouts.find((v) => v.id === versionId) ?? version;
    if (target.status !== 'APPROVED' && target.status !== 'SUPERSEDED') {
      throw new BusinessRuleError(
        'INVALID_DESIGN_VERSION_STATUS_TRANSITION',
        'Chỉ mở lại được bản mặt bằng đã duyệt hoặc đã bị thay; bản đang chờ duyệt thì duyệt / yêu cầu sửa trực tiếp',
        { designVersionId: versionId, status: target.status },
      );
    }
    const limit = await this.revisionLimitOf(version.projectId, layouts);
    if (limit.remaining === 0) {
      throw new BusinessRuleError(
        'REVISION_LIMIT_REACHED',
        REVISION_LIMIT_REACHED_MESSAGE,
        { used: limit.used, limit: limit.limit, reason: 'LAYOUT_REOPEN' },
      );
    }
    const latest = layouts.at(-1) ?? target;
    const reopened = await this.copyForReopen(
      target,
      latest,
      layouts,
      (label) => `Reopened from ${label} at the homeowner's request`,
      'MAJOR',
    );
    const replaced = [
      ...layouts.filter((v) => v.status === 'APPROVED'),
      ...renders.filter((v) => v.status !== 'SUPERSEDED'),
    ];
    for (const v of replaced) v.supersede();
    await this.versions.saveStatuses(replaced);
    await this.contracts.tryClearStageReview(version.projectId, 'RENDER_3D');
    return reopened;
  }

  /**
   * Version mới (SUBMITTED, `EDIT`, mặc định `MINOR`; bên gọi chuyển REVISION_REQUESTED nếu cần) chép từ bản cũ `source` (scene, món kèm lựa chọn và giá snapshot,
   * file DXF), đứng sau bản mới nhất `latest` của giai đoạn; `title` nhận nhãn của `source` (v1, v1.1…).
   * `revisionType` = `MAJOR` khi bản chép tính 1 lượt Major (khách mở lại mặt bằng); bên gọi kiểm lượt trước.
   */
  private async copyForReopen(
    source: DesignVersion,
    latest: DesignVersion,
    stage: readonly DesignVersion[],
    title: (label: string) => string,
    revisionType: 'MINOR' | 'MAJOR' = 'MINOR',
  ): Promise<DesignVersion> {
    const project = await this.projects.getProjectOrThrow(source.projectId);
    const label = DesignVersion.labelsOf(stage).get(source.id) ?? '';
    const now = this.clock.now();
    const copy = Object.assign(new DesignVersion(), {
      projectId: source.projectId,
      milestoneId: source.milestoneId,
      parentVersionId: source.id,
      versionType: source.versionType,
      versionNo: latest.versionNo + 1,
      revisionType,
      sourceType: 'EDIT',
      sceneJson: source.sceneJson,
      title: title(label).replace(/\s+/g, ' '),
      description: null,
      status: 'SUBMITTED',
      sourceGenerationId: null,
      // Hành động hệ thống theo yêu cầu của khách: ghi cho Lead (người sửa tiếp).
      createdById: project.designerId ?? source.createdById,
      submittedAt: now,
      approvedAt: null,
    } satisfies Partial<DesignVersion>);
    const saved = await this.versions.createWithContent(
      copy,
      (await this.versions.findElements(source.id)).map((e) => copyElement(e)),
      await this.drawingCopies(source.id),
    );
    if (!saved) {
      throw new ConflictError(
        'DESIGN_VERSION_CONFLICT',
        'Có version khác vừa được tạo cùng lúc, vui lòng thử lại',
      );
    }
    return saved;
  }

  // ---------- Hồ sơ bàn giao (module quotations dùng; không kiểm tra quyền, ghi trong transaction của bên gọi) ----------

  /** File hồ sơ bàn giao của version (ảnh render, model 3D, tài liệu), cũ trước. */
  listHandoverAssets(versionId: string): Promise<DesignAsset[]> {
    return this.versions.findAssetsByVersion(versionId, HANDOVER_ASSET_TYPES);
  }

  /** Thêm file cho version (file đã lưu trên FileStorage, id do bên gọi sinh để làm khóa file). */
  addVersionAssets(
    versionId: string,
    assets: readonly (NewVersionAsset & { id: string })[],
  ): Promise<void> {
    return this.versions.insertAssets(
      assets.map((a) => ({ ...a, designVersionId: versionId })),
    );
  }

  /** Không có → `null`. */
  findAsset(id: string): Promise<DesignAsset | null> {
    return this.versions.findAssetById(id);
  }

  removeAsset(id: string): Promise<void> {
    return this.versions.deleteAsset(id);
  }

  /** Nội dung file của asset; file không còn trên FileStorage → `null`. */
  readAssetFile(asset: DesignAsset): Promise<Buffer | null> {
    return this.storage.read(asset.fileKey);
  }

  /** Yêu cầu sửa OPEN của version tạo từ `since` (yêu cầu sửa hồ sơ bàn giao: sau khi báo giá ACCEPTED). */
  findOpenRevisionsSince(
    versionId: string,
    since: Date,
  ): Promise<RevisionRequest[]> {
    return this.revisions.findOpenByVersionSince(versionId, since);
  }

  /** Ghi một yêu cầu sửa OPEN trên version (log, không đổi trạng thái version). */
  recordRevisionRequest(
    versionId: string,
    actorId: string,
    content: string,
  ): Promise<RevisionRequest> {
    return this.revisions.save(
      Object.assign(new RevisionRequest(), {
        designVersionId: versionId,
        requestedById: actorId,
        content,
        status: 'OPEN',
        resolvedInVersionId: null,
        resolvedAt: null,
      } satisfies Partial<RevisionRequest>),
    );
  }

  /** Các yêu cầu → RESOLVED ở `versionId` (hồ sơ bàn giao: chính version đó, không có version mới). */
  async resolveRevisions(
    requests: readonly RevisionRequest[],
    versionId: string,
    at: Date,
  ): Promise<void> {
    for (const request of requests) request.resolve(versionId, at);
    await this.revisions.saveAll(requests);
  }

  // ---------- Dùng chung với DesignCommentsService, DesignProductsService ----------

  /**
   * Version mà actor xem được (theo quyền xem dự án), kèm dự án. Customer không thấy bản DRAFT (concept chưa nộp) → 404.
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   */
  async getAccessibleVersion(
    id: string,
    actor: AuthUser,
  ): Promise<{ version: DesignVersion; project: Project }> {
    const version = await this.getVersionOrThrow(id);
    const project = await this.projects.getAccessibleProject(
      version.projectId,
      actor,
    );
    if (actor.role === 'CUSTOMER' && !version.isVisibleToCustomer()) {
      throw this.versionNotFound(id);
    }
    return { version, project };
  }

  /**
   * Như `getAccessibleVersion` nhưng chỉ bản vẽ (LAYOUT_2D / RENDER_3D): workspace 2D/3D (comment, chỉnh sửa web,
   * nháp phòng, Compare, tải DXF, yêu cầu sửa) không nhận concept.
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `CONCEPT_NOT_SUPPORTED`
   */
  async getAccessibleDrawingVersion(
    id: string,
    actor: AuthUser,
  ): Promise<{ version: DesignVersion; project: Project }> {
    const accessible = await this.getAccessibleVersion(id, actor);
    this.assertDrawingVersion(accessible.version);
    return accessible;
  }

  /** @throws BusinessRuleError `CONCEPT_NOT_SUPPORTED` */
  assertDrawingVersion(version: DesignVersion): void {
    if (version.versionType === 'CONCEPT') {
      throw new BusinessRuleError(
        'CONCEPT_NOT_SUPPORTED',
        'Concept không có bản vẽ: thao tác này chỉ dùng cho bản Layout / Products',
        { designVersionId: version.id },
      );
    }
  }

  /** Món của version kèm danh mục và lựa chọn hiện có (module ai gợi ý combo; quyền xem do bên gọi kiểm). */
  findVersionElements(versionId: string): Promise<DesignElement[]> {
    return this.versions.findElements(versionId);
  }

  /** Nhãn (v1, v1.1…) của mọi version cùng dự án và giai đoạn với `version`. */
  async labelsOfStage(version: DesignVersion): Promise<Map<string, string>> {
    return DesignVersion.labelsOf(
      await this.versions.findByStage(version.projectId, version.versionType),
    );
  }

  /**
   * `version` là bản mới nhất của giai đoạn, còn chờ khách xem (`allowApproved`: cho cả bản đã duyệt).
   * @throws BusinessRuleError `VERSION_NOT_CURRENT`
   */
  async assertCurrentVersion(
    version: DesignVersion,
    allowApproved = false,
  ): Promise<void> {
    const stage = await this.versions.findByStage(
      version.projectId,
      version.versionType,
    );
    this.currentOf(stage, version.id, allowApproved);
  }

  /** @throws BusinessRuleError `STAGE_ALREADY_APPROVED` */
  assertStageOpen(stage: readonly DesignVersion[]): void {
    const approved = stage.find((v) => v.status === 'APPROVED');
    if (approved) {
      throw new BusinessRuleError(
        'STAGE_ALREADY_APPROVED',
        'Giai đoạn đã được duyệt, không thay đổi được nữa',
        { approvedVersionId: approved.id },
      );
    }
  }

  /**
   * Bản mới nhất của giai đoạn là bản RENDER_3D do hệ thống tạo mà Lead chưa lưu lần nào
   * (`DesignVersion.isAwaitingDesigner`): lần lưu / upload đầu này của Lead không phải một vòng sửa.
   */
  isAwaitingDesigner(stage: readonly DesignVersion[]): boolean {
    const latest = stage.at(-1);
    return !!latest && DesignVersion.isAwaitingDesigner(latest, stage);
  }

  /**
   * Lần lưu / upload đầu của Lead từ bản RENDER_3D do hệ thống tạo khi duyệt mặt bằng: luôn `MINOR`, không tính Major.
   * (Bản LAYOUT_2D tạo khi khách mở lại bản 2D là bản chờ khách duyệt bình thường: Lead upload tự chọn MINOR / MAJOR.)
   */
  forcesMinor(stage: readonly DesignVersion[]): boolean {
    return this.isAwaitingDesigner(stage);
  }

  /**
   * `revision_type` thật của bản sắp tạo: `forcesMinor` → `MINOR` (bỏ qua giá trị client gửi, không tính Major; quy tắc
   * 6: từ bản thứ hai luôn có `revision_type`); còn lại = `requested`.
   */
  revisionTypeFor(
    stage: readonly DesignVersion[],
    requested: RevisionType | null,
  ): RevisionType | null {
    return this.forcesMinor(stage) ? 'MINOR' : requested;
  }

  /**
   * Quy tắc 6, 7: bản đầu không có `revisionType`; từ bản thứ hai bắt buộc; số bản MAJOR ≤ giới hạn (tính riêng từng
   * giai đoạn; RENDER_3D chỉ tính vòng hiện tại, `DesignVersion.currentRound`: sau khi khách mở lại bản 2D và duyệt lại,
   * lượt Major 3D tính lại từ đầu). `revisionType` là giá trị đã qua `revisionTypeFor`.
   * @throws BusinessRuleError `STAGE_ALREADY_APPROVED` | `REVISION_TYPE_NOT_ALLOWED` | `REVISION_TYPE_REQUIRED`
   *   | `REVISION_LIMIT_REACHED`
   */
  async assertCanAddRevision(
    projectId: string,
    stage: readonly DesignVersion[],
    revisionType: RevisionType | null,
  ): Promise<void> {
    this.assertStageOpen(stage);
    const first = DesignVersion.currentRound(stage).length === 0;
    if (first && revisionType !== null) {
      throw new BusinessRuleError(
        'REVISION_TYPE_NOT_ALLOWED',
        'Bản đầu tiên của giai đoạn không chọn MINOR / MAJOR',
        { revisionType },
      );
    }
    if (!first && revisionType === null) {
      throw new BusinessRuleError(
        'REVISION_TYPE_REQUIRED',
        'Bản sửa phải chọn MINOR hoặc MAJOR',
      );
    }
    const limit = await this.revisionLimitOf(projectId, stage);
    if (revisionType === 'MAJOR' && limit.remaining === 0) {
      throw new BusinessRuleError(
        'REVISION_LIMIT_REACHED',
        REVISION_LIMIT_REACHED_MESSAGE,
        { used: limit.used, limit: limit.limit },
      );
    }
  }

  /**
   * Bản mới nhất của giai đoạn, còn chờ khách xem (`allowApproved`: cho cả bản đã duyệt, dùng khi viết comment).
   * @throws BusinessRuleError `VERSION_NOT_CURRENT`
   */
  currentOf(
    stage: readonly DesignVersion[],
    versionId: string,
    allowApproved = false,
  ): DesignVersion {
    const latest = stage.at(-1);
    const current =
      latest?.id === versionId &&
      (latest.isAwaitingReview() ||
        (allowApproved && latest.status === 'APPROVED'))
        ? latest
        : null;
    if (!current) {
      throw new BusinessRuleError(
        'VERSION_NOT_CURRENT',
        'Chỉ thao tác được trên version hiện tại của giai đoạn',
        { designVersionId: versionId, currentVersionId: latest?.id ?? null },
      );
    }
    return current;
  }

  /**
   * File DXF của version để version mới dùng lại (asset mới trỏ cùng khóa file, không chép file), giữ tầng.
   * `floorIds`: chỉ lấy file của các tầng này (không gửi = mọi tầng).
   */
  async drawingCopies(
    versionId: string,
    floorIds?: ReadonlySet<string>,
  ): Promise<NewVersionAsset[]> {
    const drawings = await this.versions.findDrawings(versionId);
    return drawings
      .filter(
        (d) => !floorIds || (d.floorId !== null && floorIds.has(d.floorId)),
      )
      .map((d) => ({
        projectId: d.projectId,
        floorId: d.floorId,
        assetType: d.assetType,
        fileKey: d.fileKey,
        fileName: d.fileName,
        mimeType: d.mimeType,
        sizeBytes: d.sizeBytes,
        uploadedById: d.uploadedById,
      }));
  }

  /** Các tầng của căn nhà của dự án (xếp theo `level`). */
  apartmentFloors(project: Project): Promise<Floor[]> {
    return this.apartments.getFloors(project.requireApartmentId());
  }

  /** Yêu cầu sửa đang mở của bản cha → RESOLVED khi có bản sửa `versionId` (gọi trong transaction). */
  async resolvePendingRevisions(
    parentId: string,
    versionId: string,
    at: Date,
  ): Promise<void> {
    const pending = await this.revisions.findPendingByVersion(parentId);
    for (const request of pending) request.resolve(versionId, at);
    await this.revisions.saveAll(pending);
  }

  /** Chỉ Lead (Member bị chặn). @throws ForbiddenError `NOT_PROJECT_DESIGNER` */
  assertProjectDesigner(project: Project, actor: AuthUser): void {
    this.projects.assertProjectLead(project, actor);
  }

  /** @throws ForbiddenError `NOT_PROJECT_CUSTOMER` */
  assertProjectCustomer(project: Project, actor: AuthUser): void {
    if (actor.role !== 'CUSTOMER' || project.customerId !== actor.id) {
      throw new ForbiddenError(
        'NOT_PROJECT_CUSTOMER',
        'Chỉ khách hàng của dự án mới thực hiện được thao tác này',
        { projectId: project.id },
      );
    }
  }

  // ---------- Private ----------

  /**
   * File bản vẽ gốc (DXF) cả tầng: Lead và Admin luôn tải được. Member (Designer khác Lead, đã qua
   * `getAccessibleProject`) không tải file tổng, chỉ tải file các phòng được giao (`GET /design-versions/:id/room-file`).
   * Customer và Staff phụ trách (cũng đã qua `getAccessibleProject`) chỉ tải được DXF của bản bàn giao, sau khi khách
   * duyệt bản cuối (đợt FINAL_PACKAGE ghi `approved_version_id` = version này) và đã trả đợt đó; dự án COMPLETED vẫn
   * tải được.
   * @throws ForbiddenError `DOWNLOAD_FORBIDDEN` (`details.reason`: `USE_ROOM_FILE` | `NOT_APPROVED` | `PAYMENT_REQUIRED`)
   */
  private async assertCanDownloadDrawing(
    version: DesignVersion,
    actor: AuthUser,
  ): Promise<void> {
    if (actor.role === 'ADMIN') return;
    if (actor.role === 'DESIGNER') {
      const project = await this.projects.getProjectOrThrow(version.projectId);
      if (this.projects.isProjectLead(project, actor)) return;
      throw new ForbiddenError(
        'DOWNLOAD_FORBIDDEN',
        'Member chỉ tải được file DXF các phòng được giao (room-file)',
        { projectId: version.projectId, reason: 'USE_ROOM_FILE' },
      );
    }
    const final = await this.contracts.findStageMilestone(
      version.projectId,
      'FINAL_PACKAGE',
    );
    if (!final?.milestone.isApprovedFor(version.id)) {
      throw new ForbiddenError(
        'DOWNLOAD_FORBIDDEN',
        'File bản vẽ chỉ tải được sau khi khách hàng duyệt bản cuối (hồ sơ bàn giao)',
        { projectId: version.projectId, reason: 'NOT_APPROVED' },
      );
    }
    if (!final.milestone.isPaid()) {
      throw new ForbiddenError(
        'DOWNLOAD_FORBIDDEN',
        'Thanh toán đợt bàn giao để tải hồ sơ',
        {
          projectId: version.projectId,
          reason: 'PAYMENT_REQUIRED',
          milestoneStatus: final.milestone.status,
        },
      );
    }
  }

  private async getVersionOrThrow(id: string): Promise<DesignVersion> {
    const version = await this.versions.findById(id);
    if (!version) throw this.versionNotFound(id);
    return version;
  }

  private versionNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'DESIGN_VERSION_NOT_FOUND',
      'Không tìm thấy version thiết kế',
      { designVersionId: id },
    );
  }

  /** Tầng có bản vẽ trong version, kèm thông tin tầng, xếp theo `level` (tầng không còn trong căn thì bỏ). */
  private versionFloors(
    version: DesignVersion,
    floors: readonly Floor[],
  ): VersionFloor[] {
    const byId = new Map(floors.map((f) => [f.id, f]));
    return (version.sceneJson?.floors ?? [])
      .flatMap((f) => {
        const floor = byId.get(f.floorId);
        return floor ? [{ floor, scene: f.scene }] : [];
      })
      .sort((a, b) => a.floor.level - b.floor.level);
  }

  /**
   * Quy tắc 7: giới hạn từ `maxRevisionsPerStage`. Lượt đã dùng đếm trên `DesignVersion.currentRound(stage)`
   * (RENDER_3D: từ bản 3D đầu mới nhất do hệ thống tạo).
   */
  private async revisionLimitOf(
    projectId: string,
    stage: readonly DesignVersion[],
  ): Promise<RevisionLimit> {
    const limit = await this.maxRevisionsPerStage(projectId);
    const used = DesignVersion.countMajor(DesignVersion.currentRound(stage));
    return { limit, used, remaining: Math.max(0, limit - used) };
  }
}

/**
 * Bản do hệ thống tạo mà Lead chưa lưu / upload lần nào (`DesignVersion.isAwaitingDesigner`): khách chưa `action` được.
 */
export function notSubmittedByDesigner(
  version: Pick<DesignVersion, 'id'>,
  action: string,
): BusinessRuleError {
  return new BusinessRuleError(
    'VERSION_NOT_SUBMITTED_BY_DESIGNER',
    `Designer đang chọn sản phẩm: bản này do hệ thống tạo khi duyệt mặt bằng, chờ Designer lưu lần đầu rồi mới ${action} được`,
    { designVersionId: version.id },
  );
}

/**
 * Món chọn sản phẩm không còn bán được (`Product.isVisibleToBuyers`: sản phẩm ACTIVE và supplier đang hợp tác, cùng
 * quy tắc `findChoosable`); `product` phải tải kèm `supplier`. Món chưa chọn (`product` null) bỏ qua. Không có → `null`.
 */
export function unavailableSelections(
  selections: readonly { elementId: string; product: Product | null }[],
): BusinessRuleError | null {
  const elements = selections.flatMap(({ elementId, product }) =>
    product && !product.isVisibleToBuyers()
      ? [{ elementId, productId: product.id, productName: product.name }]
      : [],
  );
  return elements.length
    ? new BusinessRuleError(
        'PRODUCTS_UNAVAILABLE',
        'Có sản phẩm đã ngừng bán hoặc nhà cung cấp ngừng hợp tác: Designer đổi mẫu khác trước khi duyệt',
        { elements },
      )
    : null;
}

/** Lựa chọn hiện có của món (để chép sang version mới; giữ giá snapshot cũ). */
export function selectionData(e: DesignElement): SelectionData | null {
  const sel = e.selection;
  return sel
    ? {
        productId: sel.productId,
        quantity: sel.quantity,
        unitPriceSnapshot: sel.unitPriceSnapshot,
        recommendationId: sel.recommendationId,
        selectedById: sel.selectedById,
        note: sel.note,
      }
    : null;
}

/** `layout-{nhãn}[-t{tầng}]{tag}.dxf`: `-t{tầng}` chỉ khi version nhiều tầng; chưa có nhãn → `n{version_no}`. */
function layoutFileName(
  detail: Pick<VersionDetail, 'version' | 'label' | 'floors'>,
  floorId: string | null,
  tag = '',
): string {
  const { version, label, floors } = detail;
  const level = floors.find((f) => f.floor.id === floorId)?.floor.level;
  const suffix = floors.length > 1 && level !== undefined ? `-t${level}` : '';
  return `layout-${label || `n${version.versionNo}`}${suffix}${tag}.dxf`;
}

/** Chép món sang version mới (giữ tầng, handle, danh mục, vị trí, overrides) kèm lựa chọn hiện có. */
export function copyElement(e: DesignElement): NewVersionElement {
  return {
    floorId: e.floorId,
    roomId: e.roomId,
    categoryId: e.categoryId,
    name: e.name,
    elementType: e.elementType,
    position: e.position,
    widthMm: e.widthMm,
    depthMm: e.depthMm,
    heightMm: e.heightMm,
    colorCode: e.colorCode,
    note: e.note,
    dxfHandle: e.dxfHandle,
    blockName: e.blockName,
    overrides: e.overrides,
    selection: selectionData(e),
  };
}

/** Đợt thanh toán của giai đoạn thiết kế (Layout, Products); concept không có đợt riêng (DB_CONTEXT §4.5). */
export function stageMilestoneOf(
  versionType: DesignVersionType,
): 'LAYOUT_2D' | 'RENDER_3D' {
  if (versionType === 'CONCEPT') {
    throw new Error('Concept không có đợt thanh toán riêng');
  }
  return versionType;
}
