import { Decimal } from 'decimal.js';
import { Inject, Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../common/errors/index.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import {
  ContractsService,
  type StageMilestone,
  type StageReview,
} from '../contracts/contracts.service.js';
import type { Product } from '../products/entities/product.entity.js';
import {
  type ProductFile,
  type ProductFileKind,
  ProductsService,
} from '../products/products.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import { CommentsRepository } from './comments.repository.js';
import { DesignCommentsService } from './design-comments.service.js';
import { DesignConceptsService } from './design-concepts.service.js';
import { DesignQuantitiesService } from './design-quantities.service.js';
import {
  DesignRoomUploadsService,
  type PreparedLayoutMerge,
} from './design-room-uploads.service.js';
import { DesignRoomsService } from './design-rooms.service.js';
import {
  DesignVersionsRepository,
  type NewVersionAsset,
  type NewVersionElement,
} from './design-versions.repository.js';
import {
  copyElement,
  DesignsService,
  notSubmittedByDesigner,
  selectionData,
  stageMilestoneOf,
  unavailableSelections,
  type VersionDetail,
} from './designs.service.js';
import {
  type ComparableElement,
  DesignElement,
  type ElementComparison,
  type ProductFit,
} from './entities/design-element.entity.js';
import {
  type DesignSourceType,
  DesignVersion,
  type DesignVersionType,
  type FloorSceneChange,
  RENDER_APPROVED_EVENT,
  type RenderApprovedEvent,
  type RevisionType,
} from './entities/design-version.entity.js';
import {
  type ChoosableProduct,
  type EditableElement,
  ProductSelection,
  RECOMMENDATIONS_REFERENCED_EVENT,
  type RecommendationsReferencedEvent,
} from './entities/product-selection.entity.js';

const LAYOUT: DesignVersionType = 'LAYOUT_2D';
const RENDER: DesignVersionType = 'RENDER_3D';

export interface ProductOption {
  product: Product;
  fit: ProductFit;
  /** Đang là mẫu được chọn cho món. */
  current: boolean;
}

export interface ProductOptions extends Paginated<ProductOption> {
  elementId: string;
}

export interface SaveEditInput {
  title: string;
  description: string | null;
  /** Bắt buộc, trừ lần lưu đầu từ bản RENDER_3D do hệ thống tạo (khi đó bỏ qua, luôn MINOR). */
  revisionType: RevisionType | null;
  /** `recommendationId`: gợi ý AI của chính bản đang sửa có cặp món / sản phẩm này (v22). */
  selections: {
    elementId: string;
    productId: string;
    recommendationId?: string | null;
  }[];
  overrides: { elementId: string; overrides: Record<string, unknown> }[];
  chooseAllRemaining: boolean;
  /** Comment gốc OPEN đang hiện ở bản đang sửa (kể cả chuyển từ bản trước) đã xử lý trong lần lưu này. */
  addressedCommentIds: string[];
  /** Nháp phòng READY của bản đang sửa, gộp vào version mới (thay đổi của Lead đè theo món). */
  roomDraftIds: string[];
  /** v24: lý do bản vượt hạn mức ngân sách (bắt buộc khi vượt, gửi kèm cho khách). */
  overBudgetReason: string | null;
}

/** Món của một version khi so sánh: dữ liệu so + bản ghi gốc để trả về API. */
export interface ComparedElement extends ComparableElement {
  element: DesignElement;
}

export interface VersionComparison {
  from: { version: DesignVersion; label: string };
  to: { version: DesignVersion; label: string };
  elements: ElementComparison<ComparedElement>;
  wallsChanged: boolean;
  openingsChanged: boolean;
  /** Tường / cửa đổi theo từng tầng. */
  sceneChanges: FloorSceneChange[];
  /** RENDER_3D: tổng tạm tính 2 bản và chênh lệch (to − from); bản khác `null`. */
  totals: { from: string; to: string; delta: string } | null;
}

/** Version vừa lưu, kèm phòng "Choose all remaining" đã bỏ qua vì đang giao cho Member. */
export interface SavedEdit extends VersionDetail {
  skippedRoomIds: string[];
  /** Gộp nháp có thay đổi vị trí (file DXF tổng mới); không có → `null`. */
  layoutMerge: Pick<PreparedLayoutMerge, 'addedHandles' | 'skipped'> | null;
}

/**
 * Duyệt giai đoạn (Layout, Products), Core 4 – chọn sản phẩm thật, Compare 2 version (DB_CONTEXT §4.5, §4.6,
 * §6 quy tắc 5, 6, 7, 9). Tách khỏi `DesignsService` vì service đó đã ~600 dòng; dùng lại các kiểm tra chung của nó.
 * - Duyệt mặt bằng → bản RENDER_3D đầu tiên (`EDIT`, chép món) + dự án PRODUCT_SELECTION.
 * - Lưu chỉnh sửa trên web = 1 version RENDER_3D `EDIT` mới: chép món + lựa chọn của bản cha, đổi mẫu trong cùng
 *   danh mục, chỉnh `overrides`, "Choose all remaining". Không thêm / xóa / dời món (việc của AutoCAD).
 * - Duyệt (cả Layout lẫn Products) bị chặn khi còn comment gốc OPEN hiện ở version đó (`COMMENTS_OPEN`);
 *   duyệt Layout bị chặn khi còn món "Chưa xác định" (`UNKNOWN_BLOCKS`); duyệt Products bị chặn khi còn món chưa chọn
 *   (`PRODUCTS_NOT_CHOSEN`, kể cả món không có danh mục) → dự án QUOTING.
 * - Model 3D của sản phẩm: mọi người xem được dự án đều tải được (quyền theo dự án, không theo role của products).
 */
@Injectable()
export class DesignProductsService {
  constructor(
    private readonly versions: DesignVersionsRepository,
    private readonly comments: CommentsRepository,
    private readonly designs: DesignsService,
    private readonly designComments: DesignCommentsService,
    private readonly concepts: DesignConceptsService,
    private readonly rooms: DesignRoomsService,
    private readonly roomUploads: DesignRoomUploadsService,
    private readonly projects: ProjectsService,
    private readonly products: ProductsService,
    private readonly contracts: ContractsService,
    private readonly quantities: DesignQuantitiesService,
    private readonly uow: UnitOfWork,
    private readonly events: EventEmitter2,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // ---------- Duyệt giai đoạn ----------

  /**
   * CONCEPT: khách chọn 1 concept (`DesignConceptsService.approve`), các concept khác giữ nguyên.
   * Khách duyệt bản hiện tại hoặc một bản cũ (quy tắc 7) → APPROVED, các bản mới hơn → SUPERSEDED; trong cùng transaction:
   * - LAYOUT_2D: không còn món "Chưa xác định"; tạo bản RENDER_3D đầu tiên (quy tắc 5), dự án → PRODUCT_SELECTION
   * - RENDER_3D: mọi món FURNITURE/DECOR/LIGHTING phải đã chọn mẫu, dự án → QUOTING
   * - cả hai: không còn comment gốc OPEN hiện ở version được duyệt
   * Bản RENDER_3D do hệ thống tạo mà Lead chưa lưu lần nào → `VERSION_NOT_SUBMITTED_BY_DESIGNER`.
   * Thứ tự kiểm tra: `VERSION_NOT_SUBMITTED_BY_DESIGNER` → `UNKNOWN_BLOCKS` → `COMMENTS_OPEN` → `PRODUCTS_UNAVAILABLE`
   * → `PRODUCTS_NOT_CHOSEN`.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `STAGE_ALREADY_APPROVED` | `VERSION_NOT_SUBMITTED_BY_DESIGNER` | `UNKNOWN_BLOCKS` | `COMMENTS_OPEN`
   *   | `PRODUCTS_UNAVAILABLE` (món chọn sản phẩm ngừng bán / supplier ngừng hợp tác) | `PRODUCTS_NOT_CHOSEN`
   *   | `INVALID_PROJECT_STATUS_TRANSITION` | `PROJECT_NOT_IN_DESIGN` | `INVALID_DESIGN_VERSION_STATUS_TRANSITION`
   */
  async approve(versionId: string, actor: AuthUser): Promise<VersionDetail> {
    const { version, project } = await this.designs.getAccessibleVersion(
      versionId,
      actor,
    );
    this.designs.assertProjectCustomer(project, actor);
    if (version.versionType === 'CONCEPT') {
      // Khách chọn 1 concept: không có đợt thanh toán, không kiểm UNKNOWN_BLOCKS / COMMENTS_OPEN / PRODUCTS_NOT_CHOSEN.
      await this.concepts.approve(version, project);
      return this.designs.getVersion(versionId, actor);
    }
    const released = await this.uow.run(() =>
      this.approveInStage(version, project, actor.id, false),
    );
    await this.contracts.notifyMilestoneInvoiced(project, released);
    return this.designs.getVersion(versionId, actor);
  }

  /**
   * Job tự duyệt (quy tắc 8): hết hạn duyệt mà khách chưa duyệt / chưa yêu cầu sửa → hệ thống duyệt bản hiện tại của
   * giai đoạn thay khách (`auto_approved = true`), cùng điều kiện và hệ quả như khách duyệt. Commit xong email yêu cầu
   * thanh toán. Lỗi nghiệp vụ (bên gọi bỏ hạn duyệt và báo Staff):
   * @throws BusinessRuleError `VERSION_NOT_SUBMITTED` (bản hiện tại không chờ duyệt) | `VERSION_NOT_SUBMITTED_BY_DESIGNER`
   *   | `UNKNOWN_BLOCKS` | `COMMENTS_OPEN` | `PRODUCTS_UNAVAILABLE`
   *   | `PRODUCTS_NOT_CHOSEN` | `STAGE_ALREADY_APPROVED` | `INVALID_PROJECT_STATUS_TRANSITION`
   */
  async autoApproveStage(
    projectId: string,
    stageType: 'LAYOUT_2D' | 'RENDER_3D',
  ): Promise<void> {
    const project = await this.projects.getProjectOrThrow(projectId);
    const released = await this.uow.run(async () => {
      const stage = await this.versions.findByStageForUpdate(
        projectId,
        stageType,
      );
      const current = stage.at(-1);
      if (current?.status !== 'SUBMITTED') {
        throw new BusinessRuleError(
          'VERSION_NOT_SUBMITTED',
          'Bản hiện tại của giai đoạn không ở trạng thái chờ khách duyệt',
          { projectId, stageType, status: current?.status ?? null },
        );
      }
      // Hệ thống duyệt thay khách: ghi theo customer của dự án (vd người tạo báo giá).
      return this.approveInStage(current, project, project.customerId, true);
    });
    await this.contracts.notifyMilestoneInvoiced(project, released);
  }

  /**
   * Phần chạy trong transaction duyệt (khách hoặc job): version → APPROVED, bản mới hơn → SUPERSEDED; Layout → bản
   * RENDER_3D đầu tiên + dự án PRODUCT_SELECTION; Products → dự án QUOTING + event tạo báo giá; đợt của giai đoạn
   * PENDING → INVOICED (không có đợt / đã phát hành → `null`). Trả đợt vừa phát hành để gửi email sau commit.
   */
  private async approveInStage(
    version: DesignVersion,
    project: Project,
    actorId: string,
    autoApproved: boolean,
  ): Promise<StageMilestone | null> {
    const stage = await this.versions.findByStageForUpdate(
      version.projectId,
      version.versionType,
    );
    this.designs.assertStageOpen(stage);
    const target = stage.find((v) => v.id === version.id) ?? version;
    if (DesignVersion.isAwaitingDesigner(target, stage)) {
      throw notSubmittedByDesigner(target, 'duyệt');
    }
    await this.assertApprovable(target);
    const now = this.clock.now();
    const newer = stage.filter((v) => v.versionNo > target.versionNo);
    target.approve(now);
    for (const v of newer) v.supersede();
    await this.versions.saveStatuses([target, ...newer]);
    if (target.versionType === LAYOUT) {
      await this.createFirstRender(target, project, now);
      await this.projects.advanceDesignStage(project.id, 'PRODUCT_SELECTION');
    } else {
      await this.projects.advanceDesignStage(project.id, 'QUOTING');
      // Module quotations tạo báo giá DRAFT trong cùng transaction (listener lỗi → rollback cả lần duyệt).
      await this.events.emitAsync(RENDER_APPROVED_EVENT, {
        versionId: target.id,
        projectId: project.id,
        actorId,
      } satisfies RenderApprovedEvent);
    }
    // Quy tắc 8: đợt của giai đoạn → INVOICED. Duyệt lại sau khi khách yêu cầu đổi báo giá (RENDER_3D) hoặc mở lại bản
    // 2D (LAYOUT_2D): đợt đã INVOICED / PAID / OVERDUE → `null`, không phát hành lại, không lỗi.
    return this.contracts.tryApproveStageMilestone(
      project.id,
      stageMilestoneOf(target.versionType),
      target.id,
      now,
      autoApproved,
    );
  }

  // ---------- Chọn sản phẩm (Core 4) ----------

  /**
   * Sản phẩm chọn được cho món: ACTIVE, supplier đang hợp tác, cùng danh mục (mọi supplier), rẻ trước,
   * kèm kết quả so kích thước. Món chưa có danh mục → danh sách rỗng.
   * Khách chỉ xem sản phẩm thật và giá khi đã trả đợt mặt bằng (LAYOUT_2D), như model 3D (`downloadProductFile`).
   * @throws NotFoundError `DESIGN_ELEMENT_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `PREVIOUS_MILESTONE_UNPAID` (khách, đợt LAYOUT_2D chưa PAID)
   */
  async productOptions(
    elementId: string,
    actor: AuthUser,
    page: PageRequest,
  ): Promise<ProductOptions> {
    const { element, project } = await this.getAccessibleElementInProject(
      elementId,
      actor,
    );
    if (actor.role === 'CUSTOMER') {
      await this.contracts.assertStagePaid(project.id, 'LAYOUT_2D');
    }
    if (!element.categoryId) {
      return {
        items: [],
        page: page.page,
        limit: page.limit,
        total: 0,
        elementId,
      };
    }
    // phong cách mong muốn của dự án lên đầu (không có thì giữ thứ tự rẻ trước)
    const result = project.preferredStyleId
      ? await this.products.searchChoosableByCategory(
          element.categoryId,
          page,
          project.preferredStyleId,
        )
      : await this.products.searchChoosableByCategory(element.categoryId, page);
    const wallHeight = DesignVersion.sceneOf(
      element.designVersion?.sceneJson ?? null,
      element.floorId,
    )?.wallHeight;
    const wallHeightMm =
      typeof wallHeight === 'number' ? Math.round(wallHeight * 1000) : null;
    return {
      ...result,
      elementId,
      items: result.items.map((product) => ({
        product,
        fit: DesignElement.fitOf(element, product, wallHeightMm),
        current: element.selection?.productId === product.id,
      })),
    };
  }

  /**
   * Ảnh / model 3D (.glb) của sản phẩm đang chọn cho món (không gửi `productId`) hoặc của một lựa chọn hợp lệ
   * (cùng danh mục, đang bán). Quyền: người xem được dự án (không theo role của products).
   * Khách chỉ xem model 3D đồ thật khi đã trả đợt mặt bằng (LAYOUT_2D), như quy tắc chọn đồ; ảnh không chặn.
   * @throws NotFoundError `DESIGN_ELEMENT_NOT_FOUND` | `PROJECT_NOT_FOUND` | `PRODUCT_NOT_FOUND` | `PRODUCT_FILE_NOT_FOUND`
   * @throws BusinessRuleError `PREVIOUS_MILESTONE_UNPAID` (khách, model 3D, đợt LAYOUT_2D chưa PAID)
   */
  async downloadProductFile(
    elementId: string,
    actor: AuthUser,
    kind: ProductFileKind,
    productId?: string,
  ): Promise<ProductFile> {
    const { element, project } = await this.getAccessibleElementInProject(
      elementId,
      actor,
    );
    if (kind === 'model-3d' && actor.role === 'CUSTOMER') {
      await this.contracts.assertStagePaid(project.id, 'LAYOUT_2D');
    }
    const selected = element.selection?.productId ?? null;
    const target = productId ?? selected;
    if (!target) throw this.productNotFound(elementId, null);
    if (target !== selected) {
      const [option] = await this.products.findChoosable({ ids: [target] });
      if (
        !option ||
        !element.categoryId ||
        option.categoryId !== element.categoryId
      ) {
        throw this.productNotFound(elementId, target);
      }
    }
    return this.products.readProductFile(target, kind);
  }

  /**
   * Designer lưu chỉnh sửa trên bản RENDER_3D hiện tại → version RENDER_3D `EDIT` mới (một transaction):
   * bản cha → SUPERSEDED, chép món + lựa chọn, áp đổi mẫu / overrides / "Choose all remaining",
   * yêu cầu sửa đang mở của bản cha → RESOLVED, `addressedCommentIds` (Lead gửi) + comment Member đánh dấu trong các
   * nháp được gộp → ADDRESSED, gộp nháp `roomDraftIds` rồi xóa, nháp còn lại chuyển sang version mới.
   * Minor / Major và giới hạn Major tính riêng cho RENDER_3D; lần lưu đầu từ bản do hệ thống tạo luôn MINOR (bỏ qua
   * `revisionType` client gửi).
   * RENDER_3D: mỗi lần lưu là gửi khách duyệt, nên đợt LAYOUT_2D phải PAID (kể cả khi mở lại sau yêu cầu đổi báo giá);
   * không thì Lead không lưu được. Nháp phòng của Member không bị chặn.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER` (chỉ Lead) | `ROOM_ASSIGNED_TO_MEMBER`
   * @throws BadRequestError `INVALID_ADDRESSED_COMMENTS` | `INVALID_ROOM_DRAFTS` | `INVALID_RECOMMENDATION` (module ai)
   * @throws ConflictError `VERSION_NOT_CURRENT` | `ROOM_DRAFT_CONFLICT`
   * @throws BusinessRuleError `VERSION_NOT_EDITABLE` | `PROJECT_NOT_IN_PRODUCT_SELECTION` | `PREVIOUS_MILESTONE_UNPAID`
   *   | `ROOM_DRAFT_NOT_READY`
   *   | `STAGE_ALREADY_APPROVED` | `REVISION_LIMIT_REACHED` | `REVISION_TYPE_REQUIRED`
   *   | `ELEMENT_NOT_IN_VERSION` | `PRODUCT_NOT_AVAILABLE` | `PRODUCT_CATEGORY_MISMATCH` | `NO_CHANGES`
   */
  async saveEdit(
    versionId: string,
    actor: AuthUser,
    input: SaveEditInput,
  ): Promise<SavedEdit> {
    const { version, project } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    this.designs.assertProjectDesigner(project, actor);
    const stageType = version.versionType;
    // Layout: chỉ gộp nháp có thay đổi vị trí (Member upload DXF), không đổi mẫu / overrides trên web.
    const layout = stageType === LAYOUT;
    if (
      (stageType !== RENDER && !layout) ||
      (layout &&
        (input.selections.length ||
          input.overrides.length ||
          input.chooseAllRemaining ||
          !input.roomDraftIds.length))
    ) {
      throw new BusinessRuleError(
        'VERSION_NOT_EDITABLE',
        'Chỉ chỉnh sửa trên web được bản chọn sản phẩm (RENDER_3D); ở mặt bằng chỉ gộp được nháp DXF của Member, còn lại sửa trong AutoCAD rồi upload',
        { versionType: stageType },
      );
    }
    const requiredStatus = layout ? 'IN_DESIGN' : 'PRODUCT_SELECTION';
    if (project.status !== requiredStatus) {
      throw new BusinessRuleError(
        layout ? 'PROJECT_NOT_IN_DESIGN' : 'PROJECT_NOT_IN_PRODUCT_SELECTION',
        layout
          ? 'Dự án không ở giai đoạn mặt bằng'
          : 'Dự án không ở giai đoạn chọn sản phẩm',
        { status: project.status },
      );
    }
    // Nộp bản chọn sản phẩm cho khách duyệt: khách phải trả đợt mặt bằng trước.
    if (!layout) await this.contracts.assertStagePaid(project.id, 'LAYOUT_2D');
    // Nháp có thay đổi vị trí: dựng file DXF tổng trước transaction (lưu storage); Minor / Major do Lead chọn.
    const prepared = await this.roomUploads.prepareLayoutMerge(
      version,
      input.roomDraftIds,
    );
    let result: {
      id: string;
      skippedRoomIds: string[];
      sourceKeys: string[];
      review: StageReview | null;
    };
    try {
      result = await this.uow.run(async () => {
        const stage = await this.versions.findByStageForUpdate(
          project.id,
          stageType,
        );
        // Lần lưu đầu từ bản RENDER_3D do hệ thống tạo: luôn MINOR (bỏ qua giá trị client gửi, không tính Major), kể cả
        // khi gộp nháp có thay đổi vị trí (nháp chuyển từ Layout); các lần sau Lead chọn MINOR / MAJOR như khi upload
        // (kể cả gộp nháp có thay đổi vị trí; thiếu → REVISION_TYPE_REQUIRED, MAJOR hết lượt → REVISION_LIMIT_REACHED).
        const revisionType: RevisionType | null = this.designs.forcesMinor(
          stage,
        )
          ? 'MINOR'
          : input.revisionType;
        await this.designs.assertCanAddRevision(
          project.id,
          stage,
          revisionType,
        );
        if (stage.at(-1)?.id !== versionId) {
          throw new ConflictError(
            'VERSION_NOT_CURRENT',
            'Chỉ lưu được trên version hiện tại của giai đoạn',
            {
              designVersionId: versionId,
              currentVersionId: stage.at(-1)?.id ?? null,
            },
          );
        }
        const parent = this.designs.currentOf(stage, versionId);
        await this.designComments.assertOpenRootsVisibleAt(
          input.addressedCommentIds,
          parent,
        );
        const elements = await this.versions.findElements(parent.id);
        await this.rooms.assertNotInMemberRooms(
          project,
          elements,
          [...input.selections, ...input.overrides].map((c) => c.elementId),
        );
        const merged = await this.rooms.mergeDrafts(
          parent,
          input.roomDraftIds,
          { selections: input.selections, overrides: input.overrides },
          elements,
        );
        if (prepared) {
          this.roomUploads.assertDraftsUnchanged(prepared, merged.drafts);
        } else if (merged.layoutChanges.length) {
          throw new ConflictError(
            'ROOM_DRAFT_CHANGED',
            'Nháp vừa được sửa trong lúc gộp, vui lòng thử lại',
            { draftIds: merged.draftIds },
          );
        }
        // v22: gợi ý AI ghi ở lựa chọn của Lead → module ai kiểm (lỗi → rollback cả lần lưu).
        const references = input.selections.flatMap((sel) =>
          sel.recommendationId
            ? [
                {
                  recommendationId: sel.recommendationId,
                  elementId: sel.elementId,
                  productId: sel.productId,
                },
              ]
            : [],
        );
        if (references.length) {
          await this.events.emitAsync(RECOMMENDATIONS_REFERENCED_EVENT, {
            designVersionId: parent.id,
            projectId: project.id,
            references,
          } satisfies RecommendationsReferencedEvent);
        }
        if (layout && !prepared) {
          throw new BusinessRuleError(
            'NO_CHANGES',
            'Nháp chưa có thay đổi vị trí nào để gộp',
            { roomDraftIds: merged.draftIds },
          );
        }
        const content = prepared
          ? await this.roomUploads.buildMergedContent(
              project,
              parent,
              prepared,
              actor.id,
            )
          : null;
        // Có file tổng mới: món đọc lại từ file đó; thay đổi đổi mẫu tham chiếu món bản cha → đổi sang id tạm `#i`.
        const editable: EditableElement[] = content
          ? content.elements.map((e, i) => ({
              id: `#${i}`,
              roomId: e.roomId,
              categoryId: e.categoryId,
              blockName: e.blockName,
              overrides: e.overrides,
              selection: e.selection ?? null,
            }))
          : elements.map(toEditable);
        const idOf = (parentId: string): string | null => {
          if (!content) return parentId;
          const i = content.indexOfParent.get(parentId);
          return i === undefined ? null : `#${i}`;
        };
        const remap = <T extends { elementId: string }>(list: readonly T[]) =>
          list.flatMap((c) => {
            const elementId = idOf(c.elementId);
            return elementId ? [{ ...c, elementId }] : [];
          });
        const selections = remap(merged.selections);
        const overrides = remap(merged.overrides);
        const selectedByOf = new Map(
          [...merged.selectedByOf].flatMap(([parentId, by]) => {
            const id = idOf(parentId);
            return id ? [[id, by] as const] : [];
          }),
        );
        const recommendationOf = new Map(
          references.flatMap((r) => {
            const id = idOf(r.elementId);
            return id ? [[id, r.recommendationId] as const] : [];
          }),
        );
        // Layout: món lấy nguyên từ file tổng (không có sản phẩm), không áp đổi mẫu.
        const plan = layout
          ? null
          : await this.planProductEdit(
              editable,
              selections,
              overrides,
              selectedByOf,
              recommendationOf,
              project,
              input,
              actor.id,
            );
        if (plan && !content && plan.changed === 0) {
          throw new BusinessRuleError(
            'NO_CHANGES',
            'Không có thay đổi nào so với bản hiện tại',
            { unchosen: plan.unchosen, skippedRoomIds: plan.skippedRoomIds },
          );
        }
        // v24: bản gửi khách phải nằm trong hạn mức ngân sách, vượt ≤ 30% thì kèm lý do, > 30% thì chặn.
        const overrun = plan
          ? await this.quantities.checkSubmissionBudget(
              project,
              ProductSelection.totalOf(plan.items.map((i) => i.selection)),
              input.overBudgetReason,
            )
          : null;
        const now = this.clock.now();
        parent.supersede();
        await this.versions.saveStatuses([parent]);
        // Quy tắc 8: bản mới chờ khách duyệt → hạn duyệt của đợt giai đoạn.
        const review = await this.contracts.tryStartStageReview(
          project.id,
          stageMilestoneOf(stageType),
          now,
        );
        const byId = new Map(elements.map((e) => [e.id, e]));
        const saved = await this.createVersion(
          {
            projectId: project.id,
            milestoneId: review?.milestone.id ?? null,
            parentVersionId: parent.id,
            versionNo: (stage.at(-1)?.versionNo ?? 0) + 1,
            revisionType,
            sceneJson: content?.sceneJson ?? parent.sceneJson,
            title: input.title,
            description: input.description,
            createdById: actor.id,
            submittedAt: now,
          },
          plan
            ? plan.items.map((item, i) => ({
                ...(content
                  ? content.elements[i]
                  : copyElement(byId.get(item.source.id) as DesignElement)),
                overrides: item.overrides,
                selection: item.selection,
              }))
            : (content?.elements ?? []),
          content?.assets ?? (await this.designs.drawingCopies(parent.id)),
          content ? 'UPLOAD' : 'EDIT',
          stageType,
        );
        await this.designs.resolvePendingRevisions(parent.id, saved.id, now);
        if (overrun && input.overBudgetReason) {
          await this.quantities.noteOverBudget(
            saved.id,
            actor.id,
            input.overBudgetReason,
            overrun,
          );
        }
        // Comment Member đánh dấu đã xử lý trong nháp được gộp: chỉ lấy comment gốc còn OPEN hiện ở bản cha
        // (id không còn hợp lệ thì bỏ qua), cùng danh sách Lead gửi (đã kiểm ở trên).
        const addressedFromDrafts =
          await this.designComments.openRootIdsVisibleAt(
            merged.addressedCommentIds,
            parent,
          );
        await this.designComments.markAddressedIn(
          [...input.addressedCommentIds, ...addressedFromDrafts],
          saved,
        );
        await this.rooms.removeDrafts(merged.draftIds);
        await this.rooms.carryForward(parent.id, saved);
        return {
          id: saved.id,
          skippedRoomIds: plan?.skippedRoomIds ?? [],
          sourceKeys: merged.drafts.flatMap((d) => d.sourceFileKey ?? []),
          review,
        };
      });
    } catch (error) {
      await this.roomUploads.discard(prepared);
      throw error;
    }
    await this.roomUploads.cleanupSourceFiles(result.sourceKeys);
    await this.contracts.notifyStageReview(project, result.review, input.title);
    return {
      ...(await this.designs.getVersion(result.id, actor)),
      skippedRoomIds: result.skippedRoomIds,
      layoutMerge: prepared
        ? { addedHandles: prepared.addedHandles, skipped: prepared.skipped }
        : null,
    };
  }

  /** Áp đổi mẫu / overrides / "Choose all remaining" lên danh sách món (RENDER_3D). */
  private async planProductEdit(
    editable: EditableElement[],
    selections: { elementId: string; productId: string }[],
    overrides: { elementId: string; overrides: Record<string, unknown> }[],
    selectedByOf: Map<string, string>,
    recommendationOf: Map<string, string>,
    project: Project,
    input: SaveEditInput,
    actorId: string,
  ) {
    const products = await this.products.findChoosable({
      ids: selections.map((s) => s.productId),
      blockCodes: input.chooseAllRemaining
        ? [...new Set(editable.map((e) => e.blockName))]
        : [],
    });
    const choosable = products.map(toChoosable);
    return ProductSelection.planEdit({
      elements: editable,
      selections,
      overrides,
      chooseAllRemaining: input.chooseAllRemaining,
      chooseAllSkipRoomIds: input.chooseAllRemaining
        ? await this.projects.findRoomIdsAssignedToMembers(project)
        : undefined,
      products: new Map(choosable.map((p) => [p.id, p])),
      productsByBlockCode: new Map(choosable.map((p) => [p.blockCode, p])),
      actorId,
      selectedByOf,
      recommendationOf,
    });
  }

  // ---------- Compare ----------

  /**
   * So 2 version cùng dự án, cùng giai đoạn: món thêm / xóa / dời / đổi mẫu / đổi thuộc tính (ghép theo
   * `(floor_id, dxf_handle)`), tường / cửa có đổi không (theo tầng), và chênh lệch tổng tiền (RENDER_3D, cả nhà).
   * `floorId`: chỉ so món và tường / cửa của tầng đó (tổng tiền vẫn tính cả nhà).
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   * @throws BusinessRuleError `VERSION_NOT_COMPARABLE`
   */
  async compare(
    versionId: string,
    withId: string,
    actor: AuthUser,
    floorId?: string,
  ): Promise<VersionComparison> {
    const { version: from } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    const { version: to } = await this.designs.getAccessibleDrawingVersion(
      withId,
      actor,
    );
    if (
      from.projectId !== to.projectId ||
      from.versionType !== to.versionType
    ) {
      throw new BusinessRuleError(
        'VERSION_NOT_COMPARABLE',
        'Chỉ so được 2 version cùng dự án và cùng giai đoạn',
        { versionId, with: withId },
      );
    }
    const [a, b] = await Promise.all([
      this.versions.findElements(from.id),
      this.versions.findElements(to.id),
    ]);
    const labels = await this.designs.labelsOfStage(from);
    const onFloor = (list: DesignElement[]) =>
      floorId === undefined ? list : list.filter((e) => e.floorId === floorId);
    const scenes = DesignVersion.compareScenes(from.sceneJson, to.sceneJson);
    const sceneChanges = scenes.sceneChanges.filter(
      (c) => floorId === undefined || c.floorId === floorId,
    );
    const totals =
      from.versionType === RENDER
        ? (() => {
            const total = (list: DesignElement[]) =>
              ProductSelection.totalOf(list.map((e) => e.selection ?? null));
            const ta = total(a);
            const tb = total(b);
            return {
              from: ta,
              to: tb,
              delta: new Decimal(tb).minus(ta).toFixed(2),
            };
          })()
        : null;
    return {
      from: { version: from, label: labels.get(from.id) ?? '' },
      to: { version: to, label: labels.get(to.id) ?? '' },
      elements: DesignElement.compare(
        onFloor(a).map(toComparable),
        onFloor(b).map(toComparable),
      ),
      wallsChanged: sceneChanges.some((c) => c.wallsChanged),
      openingsChanged: sceneChanges.some((c) => c.openingsChanged),
      sceneChanges,
      totals,
    };
  }

  // ---------- Private ----------

  /**
   * Điều kiện duyệt `target` (gọi trong transaction, các version của giai đoạn đã khóa).
   * @throws BusinessRuleError `UNKNOWN_BLOCKS` | `COMMENTS_OPEN` | `PRODUCTS_UNAVAILABLE` | `PRODUCTS_NOT_CHOSEN`
   */
  private async assertApprovable(target: DesignVersion): Promise<void> {
    const elements = await this.versions.findElements(target.id);
    if (target.versionType === LAYOUT) {
      const unknown = elements.filter((e) => DesignElement.isUnknownBlock(e));
      if (unknown.length > 0) {
        throw new BusinessRuleError(
          'UNKNOWN_BLOCKS',
          'Còn món "Chưa xác định" (block không nhận ra danh mục): đổi tên block trong AutoCAD rồi upload lại',
          {
            unknownBlocks: unknown.map((e) => ({
              dxfHandle: e.dxfHandle,
              blockName: e.blockName,
              floorId: e.floorId,
            })),
          },
        );
      }
    }
    const openComments = await this.comments.countOpenRootsInScope({
      projectId: target.projectId,
      versionType: target.versionType,
      designVersionId: target.id,
      versionNo: target.versionNo,
    });
    if (openComments > 0) {
      throw new BusinessRuleError(
        'COMMENTS_OPEN',
        'Còn comment chưa được xử lý; Designer xử lý (ADDRESSED) hoặc khách chấp nhận trước khi duyệt',
        { openComments },
      );
    }
    if (target.versionType === RENDER) {
      // Sản phẩm đã ngừng bán / supplier ngừng hợp tác (cùng quy tắc `findChoosable`) không được duyệt và báo giá.
      const unavailable = unavailableSelections(
        elements.map((e) => ({
          elementId: e.id,
          product: e.selection?.product ?? null,
        })),
      );
      if (unavailable) throw unavailable;
      const unchosen = elements.filter((e) => DesignElement.isUnchosen(e));
      if (unchosen.length > 0) {
        throw new BusinessRuleError(
          'PRODUCTS_NOT_CHOSEN',
          'Còn món chưa chọn sản phẩm thật',
          { unchosen: unchosen.length },
        );
      }
    }
  }

  /**
   * Bản RENDER_3D đầu tiên từ mặt bằng vừa duyệt (quy tắc 5): `EDIT`, chép `scene_json` + món (handle, danh mục,
   * overrides…), dùng lại file DXF; `version_no` nối tiếp các bản RENDER_3D cũ (đã SUPERSEDED khi khách mở lại bản 2D),
   * mở đầu một vòng mới (`DesignVersion.currentRound`: lượt Major 3D tính lại từ đầu).
   * Không chọn sẵn sản phẩm nào (kể cả block trùng `block_code`): mọi món hiện model
   * mẫu của danh mục cho tới khi designer chọn đồ ("Choose all remaining" khi lưu vẫn chọn theo `block_code`), để khách
   * không xem được đồ thật trước khi trả đợt mặt bằng.
   */
  private async createFirstRender(
    layout: DesignVersion,
    project: Project,
    now: Date,
  ): Promise<void> {
    const elements = await this.versions.findElements(layout.id);
    const stage = await this.versions.findByStageForUpdate(project.id, RENDER);
    // Hành động hệ thống khi khách duyệt: ghi cho designer của dự án (người làm tiếp Core 4).
    const owner = project.designerId ?? layout.createdById;
    const label = (await this.designs.labelsOfStage(layout)).get(layout.id);
    // Bản đầu tiên do hệ thống tạo (Lead chưa chọn sản phẩm): gắn đợt RENDER_3D, không ghi hạn duyệt.
    const milestone = await this.contracts.findStageMilestone(
      project.id,
      'RENDER_3D',
    );
    const first = await this.createVersion(
      {
        projectId: project.id,
        milestoneId: milestone?.milestone.id ?? null,
        parentVersionId: layout.id,
        versionNo: (stage.at(-1)?.versionNo ?? 0) + 1,
        revisionType: null,
        sceneJson: layout.sceneJson,
        title: `Products from layout ${label ?? ''}`.trim(),
        description: null,
        createdById: owner,
        submittedAt: now,
      },
      elements.map((e) => ({ ...copyElement(e), selection: null })),
      await this.designs.drawingCopies(layout.id),
    );
    // nháp theo phòng chưa gộp ở Layout (thay đổi vị trí) chuyển sang bản chọn sản phẩm đầu tiên
    await this.rooms.carryForward(layout.id, first);
  }

  /**
   * Tạo version (SUBMITTED), mặc định RENDER_3D `EDIT`; gộp nháp có file DXF tổng mới thì `UPLOAD` (Layout: LAYOUT_2D).
   * @throws ConflictError `DESIGN_VERSION_CONFLICT`
   */
  private async createVersion(
    fields: Pick<
      DesignVersion,
      | 'projectId'
      | 'milestoneId'
      | 'parentVersionId'
      | 'versionNo'
      | 'revisionType'
      | 'sceneJson'
      | 'title'
      | 'description'
      | 'createdById'
      | 'submittedAt'
    >,
    elements: NewVersionElement[],
    assets: NewVersionAsset[],
    sourceType: DesignSourceType = 'EDIT',
    versionType: DesignVersionType = RENDER,
  ): Promise<DesignVersion> {
    const version = Object.assign(new DesignVersion(), fields, {
      versionType,
      sourceType,
      status: 'SUBMITTED',
      sourceGenerationId: null,
      approvedAt: null,
    } satisfies Partial<DesignVersion>);
    const saved = await this.versions.createWithContent(
      version,
      elements,
      assets,
    );
    if (!saved) {
      throw new ConflictError(
        'DESIGN_VERSION_CONFLICT',
        'Có version khác vừa được tạo cùng lúc, vui lòng thử lại',
      );
    }
    return saved;
  }

  /** Món (kèm version và lựa chọn) mà actor xem được, kèm dự án của món. @throws NotFoundError `DESIGN_ELEMENT_NOT_FOUND` */
  private async getAccessibleElementInProject(
    id: string,
    actor: AuthUser,
  ): Promise<{ element: DesignElement; project: Project }> {
    const element = await this.versions.findElementWithVersion(id);
    if (!element) {
      throw new NotFoundError(
        'DESIGN_ELEMENT_NOT_FOUND',
        'Không tìm thấy món',
        {
          designElementId: id,
        },
      );
    }
    const { project } = await this.designs.getAccessibleVersion(
      element.designVersionId,
      actor,
    );
    return { element, project };
  }

  private productNotFound(
    elementId: string,
    productId: string | null,
  ): NotFoundError {
    return new NotFoundError(
      'PRODUCT_NOT_FOUND',
      productId
        ? 'Sản phẩm không phải lựa chọn của món này'
        : 'Món chưa chọn sản phẩm',
      { designElementId: elementId, productId },
    );
  }
}

function toChoosable(p: Product): ChoosableProduct {
  return {
    id: p.id,
    categoryId: p.categoryId,
    blockCode: p.blockCode,
    price: p.price,
  };
}

function toEditable(e: DesignElement): EditableElement {
  return {
    id: e.id,
    roomId: e.roomId,
    categoryId: e.categoryId,
    blockName: e.blockName,
    overrides: e.overrides,
    selection: selectionData(e),
  };
}

function toComparable(e: DesignElement): ComparedElement {
  return {
    id: e.id,
    floorId: e.floorId,
    dxfHandle: e.dxfHandle,
    blockName: e.blockName,
    name: e.name,
    position: e.position,
    overrides: e.overrides,
    productId: e.selection?.productId ?? null,
    element: e,
  };
}
