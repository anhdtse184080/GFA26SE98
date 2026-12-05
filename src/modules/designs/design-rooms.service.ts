import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/index.js';
import type { CadDrawing, CadRoom } from '../../common/ports/cad-files.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ApartmentsService } from '../apartments/apartments.service.js';
import type { RoomType } from '../apartments/entities/room.entity.js';
import type { Product } from '../products/entities/product.entity.js';
import { ProductsService } from '../products/products.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import { DesignCommentsService } from './design-comments.service.js';
import { DesignVersionsRepository } from './design-versions.repository.js';
import { DesignsService, selectionData } from './designs.service.js';
import { DesignElement } from './entities/design-element.entity.js';
import { DesignVersion } from './entities/design-version.entity.js';
import { ProductSelection } from './entities/product-selection.entity.js';
import {
  type DraftLayoutChange,
  type DraftOverride,
  type DraftSelection,
  type DroppedChangeKind,
  type DroppedChangeReason,
  type DroppedDraftChange,
  RoomEditDraft,
} from './entities/room-edit-draft.entity.js';
import { RoomEditDraftsRepository } from './room-edit-drafts.repository.js';

/** Theo thứ tự ưu tiên; không khớp → `OTHER`. */
const ROOM_TYPE_PATTERNS: ReadonlyArray<[RegExp, RoomType]> = [
  [/BATH|WC|TOILET|TẮM|VỆ SINH/iu, 'BATHROOM'],
  [/BED|NGỦ/iu, 'BEDROOM'],
  [/LIVING|KHÁCH/iu, 'LIVING_ROOM'],
  [/KITCHEN|BẾP/iu, 'KITCHEN'],
  [/DINING|PHÒNG ĂN/iu, 'DINING_ROOM'],
  [/WORK|OFFICE|STUDY|LÀM VIỆC/iu, 'WORKING_ROOM'],
  [/BALCON|LOGGIA|LOGIA|BAN CÔNG/iu, 'BALCONY'],
];

export interface RoomDraftInput {
  selections: { elementId: string; productId: string }[];
  overrides: { elementId: string; overrides: Record<string, unknown> }[];
  addressedCommentIds: string[];
}

/** Scene của một tầng đã nối với bảng `rooms`, kèm phòng của từng block. */
export interface AttachedRooms {
  rooms: CadRoom[];
  warnings: string[];
  /** `roomId` theo `CadBlock.roomIndex`. */
  roomIds: (string | null)[];
}

/** Nháp kèm các sản phẩm được nhắc tới (đọc một lần, gồm cả sản phẩm đã ngừng bán). */
export interface RoomDraftList {
  drafts: RoomEditDraft[];
  products: Map<string, Product>;
}

export interface MergedEdits {
  selections: { elementId: string; productId: string }[];
  overrides: { elementId: string; overrides: Record<string, unknown> }[];
  /** Món lấy sản phẩm từ nháp → designer của nháp (`product_selections.selected_by`). */
  selectedByOf: Map<string, string>;
}

/**
 * Phòng trong bản vẽ và nháp chỉnh sửa theo phòng (DB_CONTEXT v9, §6): nối phòng đọc từ DXF với bảng `rooms`,
 * Member / Lead lưu nháp của phòng được giao, Lead gộp nháp khi lưu version EDIT, nháp chưa gộp chuyển sang version mới.
 * Tách riêng vì `DesignUploadsService`, `DesignProductsService` đã khoảng 600 dòng.
 */
@Injectable()
export class DesignRoomsService {
  constructor(
    private readonly drafts: RoomEditDraftsRepository,
    private readonly versions: DesignVersionsRepository,
    private readonly designs: DesignsService,
    private readonly designComments: DesignCommentsService,
    private readonly apartments: ApartmentsService,
    private readonly projects: ProjectsService,
    private readonly products: ProductsService,
    private readonly uow: UnitOfWork,
  ) {}

  // ---------- Phòng khi upload ----------

  /**
   * Nối phòng đọc từ DXF của một tầng với bảng `rooms` (gọi trong transaction upload). Phòng có điểm nhãn nằm trong
   * `boundary` của một phòng cùng tầng ở version cha thì dùng lại dòng cũ (giữ phân công dù tên đổi); phòng cũ bị chia
   * thì phòng mới lớn nhất giữ dòng cũ. Còn lại tìm/tạo theo tên; vùng chưa đặt tên không tạo dòng.
   */
  async attachRooms(
    apartmentId: string,
    floorId: string,
    drawing: CadDrawing,
    parentRooms: readonly CadRoom[],
  ): Promise<AttachedRooms> {
    const { rooms } = drawing.scene;
    const warnings: string[] = [];
    const inherited = this.inheritedRooms(rooms, parentRooms);
    const named = rooms.flatMap((room, index) => {
      const previous = inherited.get(index);
      if (!room.hasName && !previous) {
        warnings.push(
          `Vùng "${room.name}" (${room.area} m²) chưa có tên: món trong đó chỉ Lead sửa được.`,
        );
        return [];
      }
      const name = room.hasName ? room.name : (previous as CadRoom).name;
      if (previous && previous.name !== name) {
        warnings.push(
          `Phòng "${previous.name}" đổi tên thành "${name}": giữ nguyên người phụ trách.`,
        );
      }
      return [{ index, name, previous }];
    });
    const saved = await this.apartments.findOrCreateRooms(
      apartmentId,
      floorId,
      named.map(({ index, name, previous }) => ({
        name,
        roomType: roomTypeOf(name),
        area: rooms[index].area.toFixed(2),
        reuseRoomId: previous?.roomId ?? undefined,
      })),
    );
    const roomIds = rooms.map((): string | null => null);
    const names = rooms.map((r) => r.name);
    named.forEach(({ index, name }, i) => {
      roomIds[index] = saved[i].id;
      names[index] = name;
    });
    return {
      rooms: rooms.map((room, i) => ({
        ...room,
        name: names[i],
        roomId: roomIds[i],
      })),
      warnings,
      roomIds,
    };
  }

  // ---------- Nháp theo phòng ----------

  /**
   * Lead thấy mọi nháp của version, Member chỉ thấy nháp của mình.
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND`
   */
  async listDrafts(versionId: string, actor: AuthUser): Promise<RoomDraftList> {
    const { project } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    const drafts = await this.drafts.findByVersion(
      versionId,
      this.projects.isProjectLead(project, actor) ? undefined : actor.id,
    );
    const productIds = drafts.flatMap(({ changes }) => [
      ...changes.selections.map((s) => s.productId),
      ...changes.droppedChanges.flatMap((c) => c.productId ?? []),
    ]);
    const products = await this.products.findByIdsWithSupplier([
      ...new Set(productIds),
    ]);
    return { drafts, products: new Map(products.map((p) => [p.id, p])) };
  }

  /**
   * Lưu (thay toàn bộ) nháp của phòng được giao, về DRAFT. `baseProductId` ghi từ sản phẩm hiện tại ở lần đầu sửa món,
   * các lần sau giữ nguyên.
   * @throws ForbiddenError `ROOM_NOT_ASSIGNED`
   * @throws ConflictError `VERSION_NOT_CURRENT`
   * @throws BadRequestError `INVALID_ADDRESSED_COMMENTS`
   * @throws BusinessRuleError `PROJECT_CLOSED` | `PROJECT_NOT_IN_PRODUCT_SELECTION` | `ELEMENT_NOT_IN_VERSION`
   *   | `PRODUCT_NOT_AVAILABLE` | `PRODUCT_CATEGORY_MISMATCH`
   */
  async saveDraft(
    versionId: string,
    roomId: string,
    actor: AuthUser,
    input: RoomDraftInput,
  ): Promise<RoomEditDraft> {
    const id = await this.uow.run(async () => {
      const { version, project } = await this.lockDraftableVersion(
        versionId,
        actor,
      );
      // Layout: nháp chỉ nhận thay đổi vị trí từ DXF Member upload, không đổi mẫu / overrides trên web.
      if (version.versionType !== 'RENDER_3D') {
        throw new BusinessRuleError(
          'PROJECT_NOT_IN_PRODUCT_SELECTION',
          'Đổi mẫu / chỉnh thuộc tính chỉ làm ở giai đoạn chọn sản phẩm; ở mặt bằng sửa trong AutoCAD rồi upload',
          { status: project.status, versionType: version.versionType },
        );
      }
      const access = await this.projects.getProjectAccess(project, actor);
      if (!access.roomIds.includes(roomId)) {
        throw this.roomNotAssigned(roomId);
      }
      const elements = await this.versions.findElements(version.id);
      const byId = new Map(elements.map((e) => [e.id, e]));
      for (const { elementId } of [...input.selections, ...input.overrides]) {
        const element = byId.get(elementId);
        if (element && element.roomId !== roomId) {
          throw this.roomNotAssigned(roomId, elementId);
        }
      }
      await this.designComments.assertOpenRootsVisibleAt(
        input.addressedCommentIds,
        version,
      );
      await this.assertPlannable(elements, input, actor.id);

      const existing = await this.drafts.findByVersionAndRoom(
        version.id,
        roomId,
      );
      const baseOf = (elementId: string) => {
        const earlier = [
          ...(existing?.changes.selections ?? []),
          ...(existing?.changes.overrides ?? []),
        ].find((c) => c.elementId === elementId);
        return earlier
          ? earlier.baseProductId
          : (byId.get(elementId)?.selection?.productId ?? null);
      };
      const draft = existing ?? new RoomEditDraft();
      Object.assign(draft, {
        designVersionId: version.id,
        roomId,
        designerId: actor.id,
        status: draft.status ?? 'DRAFT',
        changes: {
          selections: input.selections.map((s): DraftSelection => ({
            elementId: s.elementId,
            productId: s.productId,
            baseProductId: baseOf(s.elementId),
          })),
          overrides: input.overrides.map((o): DraftOverride => ({
            elementId: o.elementId,
            overrides: o.overrides,
            baseProductId: baseOf(o.elementId),
          })),
          addressedCommentIds: [...new Set(input.addressedCommentIds)],
          droppedChanges: [],
          // đổi mẫu không đụng thay đổi vị trí từ DXF
          layoutChanges: existing?.layoutChanges ?? [],
          lastUpload: existing?.changes.lastUpload ?? null,
        },
      });
      draft.backToDraft();
      return (await this.drafts.save(draft)).id;
    });
    return this.getDraftOrThrow(versionId, id);
  }

  /**
   * Chủ nháp đánh dấu READY để Lead gộp.
   * @throws NotFoundError `ROOM_DRAFT_NOT_FOUND`
   * @throws ForbiddenError `ROOM_NOT_ASSIGNED`
   * @throws ConflictError `VERSION_NOT_CURRENT`
   * @throws BusinessRuleError `PROJECT_CLOSED` | `PROJECT_NOT_IN_PRODUCT_SELECTION` | `ROOM_DRAFT_EMPTY`
   *   | `INVALID_ROOM_DRAFT_STATUS_TRANSITION`
   */
  async markDraftReady(
    versionId: string,
    roomId: string,
    actor: AuthUser,
  ): Promise<RoomEditDraft> {
    const id = await this.uow.run(async () => {
      const { version } = await this.lockDraftableVersion(versionId, actor);
      const draft = await this.drafts.findByVersionAndRoom(version.id, roomId);
      if (!draft) {
        throw new NotFoundError(
          'ROOM_DRAFT_NOT_FOUND',
          'Phòng này chưa có bản nháp',
          { designVersionId: versionId, roomId },
        );
      }
      if (draft.designerId !== actor.id) throw this.roomNotAssigned(roomId);
      if (!draft.hasEdits()) {
        throw new BusinessRuleError(
          'ROOM_DRAFT_EMPTY',
          'Bản nháp chưa có thay đổi nào',
          { roomId },
        );
      }
      draft.markReady();
      return (await this.drafts.save(draft)).id;
    });
    return this.getDraftOrThrow(versionId, id);
  }

  // ---------- Gộp, chuyển nháp khi có version mới (gọi trong transaction đã khóa stage) ----------

  /**
   * Mỗi phòng một người sửa: Lead không tự sửa món trong phòng đang giao cho Member (`elementIds` = món Lead sửa trực tiếp,
   * không tính thay đổi đến từ nháp).
   * @throws ForbiddenError `ROOM_ASSIGNED_TO_MEMBER`
   */
  async assertNotInMemberRooms(
    project: Project,
    elements: readonly DesignElement[],
    elementIds: readonly string[],
  ): Promise<void> {
    if (!elementIds.length) return;
    const memberRooms =
      await this.projects.findRoomIdsAssignedToMembers(project);
    const touched = new Set(elementIds);
    const roomIds = [
      ...new Set(
        elements.flatMap((e) =>
          touched.has(e.id) && e.roomId && memberRooms.has(e.roomId)
            ? [e.roomId]
            : [],
        ),
      ),
    ];
    if (roomIds.length) {
      throw new ForbiddenError(
        'ROOM_ASSIGNED_TO_MEMBER',
        'Phòng đang giao cho Member, Lead muốn tự sửa thì giao phòng cho chính mình',
        { roomIds },
      );
    }
  }

  /**
   * Trộn nháp READY của `parent` với thay đổi của Lead; một món không được có mặt ở cả hai.
   * @throws BadRequestError `INVALID_ROOM_DRAFTS`
   * @throws BusinessRuleError `ROOM_DRAFT_NOT_READY`
   * @throws ConflictError `ROOM_DRAFT_CONFLICT`
   */
  async mergeDrafts(
    parent: DesignVersion,
    draftIds: readonly string[],
    lead: Pick<MergedEdits, 'selections' | 'overrides'>,
    elements: readonly DesignElement[] = [],
  ): Promise<
    MergedEdits & {
      draftIds: string[];
      drafts: RoomEditDraft[];
      layoutChanges: DraftLayoutChange[];
      /** Comment Member đánh dấu đã xử lý trong các nháp (hợp, chưa kiểm còn hợp lệ). */
      addressedCommentIds: string[];
    }
  > {
    const ids = [...new Set(draftIds)];
    const found = await this.drafts.findByIds(ids);
    const invalidDraftIds = ids.filter(
      (id) =>
        !found.some((d) => d.id === id && d.designVersionId === parent.id),
    );
    if (invalidDraftIds.length) {
      throw new BadRequestError(
        'INVALID_ROOM_DRAFTS',
        'Chỉ gộp được nháp của chính version đang sửa',
        { invalidDraftIds },
      );
    }
    const notReady = found.filter((d) => d.status !== 'READY');
    if (notReady.length) {
      throw new BusinessRuleError(
        'ROOM_DRAFT_NOT_READY',
        'Chỉ gộp được nháp đã đánh dấu READY',
        { draftIds: notReady.map((d) => d.id) },
      );
    }
    const byKey = DesignElement.indexByKey(elements);
    const inDrafts = new Set(
      found.flatMap((d) => [
        ...[...d.changes.selections, ...d.changes.overrides].map(
          (c) => c.elementId,
        ),
        // món bị dời / xóa bởi DXF của nháp
        ...d.layoutChanges.flatMap((c) => {
          const target =
            c.op !== 'ADD' && c.handle
              ? byKey.get(`${c.floorId}|${c.handle}`)
              : undefined;
          return target ? [target.id] : [];
        }),
      ]),
    );
    const conflicts = [...lead.selections, ...lead.overrides]
      .map((c) => c.elementId)
      .filter((id) => inDrafts.has(id));
    if (conflicts.length) {
      throw new ConflictError(
        'ROOM_DRAFT_CONFLICT',
        'Món vừa có trong nháp đang gộp vừa được Lead sửa trực tiếp',
        { elementIds: [...new Set(conflicts)] },
      );
    }
    const selections = new Map<string, string>();
    const overrides = new Map<string, Record<string, unknown>>();
    const selectedByOf = new Map<string, string>();
    for (const draft of found) {
      for (const s of draft.changes.selections) {
        selections.set(s.elementId, s.productId);
        selectedByOf.set(s.elementId, draft.designerId);
      }
      for (const o of draft.changes.overrides) {
        overrides.set(o.elementId, o.overrides);
      }
    }
    for (const s of lead.selections) selections.set(s.elementId, s.productId);
    for (const o of lead.overrides) overrides.set(o.elementId, o.overrides);
    return {
      selections: [...selections].map(([elementId, productId]) => ({
        elementId,
        productId,
      })),
      overrides: [...overrides].map(([elementId, value]) => ({
        elementId,
        overrides: value,
      })),
      selectedByOf,
      draftIds: ids,
      drafts: found,
      layoutChanges: found.flatMap((d) => d.layoutChanges),
      addressedCommentIds: [
        ...new Set(found.flatMap((d) => d.changes.addressedCommentIds)),
      ],
    };
  }

  /**
   * Gọi trong transaction gộp, sau `mergeDrafts`: nháp có thay đổi vị trí đã đổi (`updated_at` khác `stamps`, chụp lúc
   * dựng file tổng) hoặc đã mất → 409.
   * @throws ConflictError `ROOM_DRAFT_CHANGED`
   */
  assertDraftsUnchanged(
    stamps: ReadonlyMap<string, number>,
    drafts: readonly RoomEditDraft[],
  ): void {
    const changed = drafts.filter(
      (d) =>
        d.layoutChanges.length && stamps.get(d.id) !== d.updatedAt.getTime(),
    );
    const missing = [...stamps.keys()].filter(
      (id) => !drafts.some((d) => d.id === id),
    );
    if (changed.length || missing.length) {
      throw new ConflictError(
        'ROOM_DRAFT_CHANGED',
        'Nháp vừa được sửa trong lúc gộp, vui lòng thử lại',
        { draftIds: [...changed.map((d) => d.id), ...missing] },
      );
    }
  }

  removeDrafts(ids: readonly string[]): Promise<void> {
    return this.drafts.remove(ids);
  }

  /**
   * Chuyển nháp chưa gộp của `parentId` sang version mới, về DRAFT: đổi id món theo `(floor_id, dxf_handle)`. Món đã mất,
   * không còn thuộc phòng, hoặc đã đổi sản phẩm so với lúc Member bắt đầu sửa thì bỏ thay đổi (ghi `droppedChanges`),
   * không ghi đè. Nháp không còn gì thì xóa.
   */
  async carryForward(parentId: string, next: DesignVersion): Promise<void> {
    const drafts = await this.drafts.findByVersion(parentId);
    if (!drafts.length) return;
    const [oldElements, newElements] = await Promise.all([
      this.versions.findElements(parentId),
      this.versions.findElements(next.id),
    ]);
    const oldById = new Map(oldElements.map((e) => [e.id, e]));
    const newByKey = DesignElement.indexByKey(newElements);
    const oldByKey = DesignElement.indexByKey(oldElements);
    const roomAt = (floorId: string, at: { x: number; y: number }) =>
      DesignVersion.roomNear(
        next.sceneJson,
        floorId,
        [at.x, at.y],
        DesignVersion.sceneOf(next.sceneJson, floorId)?.wallThickness ?? 0.2,
      ).roomId;
    for (const draft of drafts) {
      draft.carryLayoutChanges(oldByKey, newByKey, roomAt);
      const dropped: DroppedDraftChange[] = [];
      const moved = (
        change: DraftSelection | DraftOverride,
        kind: DroppedChangeKind,
        productId: string | null,
      ): string | null => {
        const source = oldById.get(change.elementId);
        const key = source ? DesignElement.keyOf(source) : null;
        const target = key ? newByKey.get(key) : undefined;
        const current = target?.selection?.productId ?? null;
        let reason: DroppedChangeReason | null = null;
        if (!target) reason = 'ELEMENT_REMOVED';
        else if (target.roomId !== draft.roomId) reason = 'ROOM_CHANGED';
        else if (current !== change.baseProductId) reason = 'PRODUCT_CHANGED';
        if (reason === null) return target?.id ?? null;
        dropped.push({
          kind,
          elementId: change.elementId,
          floorId: source?.floorId ?? '',
          dxfHandle: source?.dxfHandle ?? null,
          productId,
          baseProductId: change.baseProductId,
          currentProductId: current,
          reason,
        });
        return null;
      };
      const selections = draft.changes.selections.flatMap((s) => {
        const elementId = moved(s, 'SELECTION', s.productId);
        return elementId ? [{ ...s, elementId }] : [];
      });
      const overrides = draft.changes.overrides.flatMap((o) => {
        const elementId = moved(o, 'OVERRIDES', null);
        return elementId ? [{ ...o, elementId }] : [];
      });
      const addressedCommentIds =
        await this.designComments.openRootIdsVisibleAt(
          draft.changes.addressedCommentIds,
          next,
        );
      const droppedChanges = [...draft.changes.droppedChanges, ...dropped];
      if (
        !selections.length &&
        !overrides.length &&
        !draft.layoutChanges.length &&
        !addressedCommentIds.length &&
        !droppedChanges.length
      ) {
        await this.drafts.remove([draft.id]);
        continue;
      }
      draft.designVersionId = next.id;
      draft.changes = {
        ...draft.changes,
        selections,
        overrides,
        addressedCommentIds,
        droppedChanges,
      };
      draft.backToDraft();
      await this.drafts.save(draft);
    }
  }

  // ---------- Private ----------

  /** Phòng mới (theo chỉ số) → phòng ở version cha mà nó thừa kế; phòng cũ bị chia thì phòng mới lớn nhất thừa kế. */
  private inheritedRooms(
    rooms: readonly CadRoom[],
    parentRooms: readonly CadRoom[],
  ): Map<number, CadRoom> {
    const winners = new Map<CadRoom, number>();
    rooms.forEach((room, index) => {
      const previous = parentRooms.find(
        (p) =>
          p.roomId &&
          p.boundary?.length &&
          DesignVersion.pointInLoop(room.label, p.boundary),
      );
      if (!previous) return;
      const winner = winners.get(previous);
      if (winner === undefined || rooms[winner].area < room.area) {
        winners.set(previous, index);
      }
    });
    return new Map([...winners].map(([previous, i]) => [i, previous]));
  }

  /**
   * Khóa các version cùng giai đoạn rồi kiểm điều kiện sửa nháp, đọc dự án sau khi khóa (gọi trong transaction):
   * RENDER_3D mới nhất khi dự án PRODUCT_SELECTION, hoặc LAYOUT_2D mới nhất khi dự án IN_DESIGN (kể cả đang chờ duyệt;
   * ở Layout nháp chỉ có thay đổi vị trí từ DXF).
   * @throws ConflictError `VERSION_NOT_CURRENT`
   * @throws BusinessRuleError `PROJECT_CLOSED` | `PROJECT_NOT_IN_PRODUCT_SELECTION` | `PROJECT_NOT_IN_DESIGN`
   *   | `VERSION_NOT_EDITABLE`
   */
  async lockDraftableVersion(
    versionId: string,
    actor: AuthUser,
  ): Promise<{ version: DesignVersion; project: Project }> {
    const { version } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    const stageType = version.versionType;
    if (stageType !== 'RENDER_3D' && stageType !== 'LAYOUT_2D') {
      throw new BusinessRuleError(
        'VERSION_NOT_EDITABLE',
        'Chỉ có nháp theo phòng ở bản mặt bằng (LAYOUT_2D) và bản chọn sản phẩm (RENDER_3D)',
        { versionType: stageType },
      );
    }
    const stage = await this.versions.findByStageForUpdate(
      version.projectId,
      stageType,
    );
    const { project } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    project.assertNotClosed();
    if (stageType === 'RENDER_3D' && project.status !== 'PRODUCT_SELECTION') {
      throw new BusinessRuleError(
        'PROJECT_NOT_IN_PRODUCT_SELECTION',
        'Dự án không ở giai đoạn chọn sản phẩm',
        { status: project.status },
      );
    }
    if (stageType === 'LAYOUT_2D' && project.status !== 'IN_DESIGN') {
      throw new BusinessRuleError(
        'PROJECT_NOT_IN_DESIGN',
        'Dự án không ở giai đoạn mặt bằng',
        { status: project.status },
      );
    }
    const latest = stage.at(-1);
    if (latest?.id !== versionId) {
      throw new ConflictError(
        'VERSION_NOT_CURRENT',
        'Chỉ sửa nháp được trên version mới nhất của giai đoạn',
        { designVersionId: versionId, currentVersionId: latest?.id ?? null },
      );
    }
    return { version: latest, project };
  }

  /** Thử dựng bản EDIT để báo sai sản phẩm / danh mục ngay khi lưu nháp. */
  private async assertPlannable(
    elements: readonly DesignElement[],
    input: RoomDraftInput,
    actorId: string,
  ): Promise<void> {
    const products = await this.products.findChoosable({
      ids: input.selections.map((s) => s.productId),
      blockCodes: [],
    });
    ProductSelection.planEdit({
      elements: elements.map((e) => ({
        id: e.id,
        roomId: e.roomId,
        categoryId: e.categoryId,
        blockName: e.blockName,
        overrides: e.overrides,
        selection: selectionData(e),
      })),
      selections: input.selections,
      overrides: input.overrides,
      chooseAllRemaining: false,
      products: new Map(
        products.map((p) => [
          p.id,
          {
            id: p.id,
            categoryId: p.categoryId,
            blockCode: p.blockCode,
            price: p.price,
          },
        ]),
      ),
      productsByBlockCode: new Map(),
      actorId,
    });
  }

  /** Đọc lại kèm phòng và tên designer để trả API. */
  private async getDraftOrThrow(
    versionId: string,
    id: string,
  ): Promise<RoomEditDraft> {
    const draft = (await this.drafts.findByVersion(versionId)).find(
      (d) => d.id === id,
    );
    if (!draft) {
      throw new NotFoundError(
        'ROOM_DRAFT_NOT_FOUND',
        'Không tìm thấy bản nháp',
        { designVersionId: versionId },
      );
    }
    return draft;
  }

  private roomNotAssigned(roomId: string, elementId?: string): ForbiddenError {
    return new ForbiddenError(
      'ROOM_NOT_ASSIGNED',
      'Chỉ sửa được món trong phòng được giao cho bạn',
      { roomId, elementId: elementId ?? null },
    );
  }
}

function roomTypeOf(name: string): RoomType {
  return ROOM_TYPE_PATTERNS.find(([re]) => re.test(name))?.[1] ?? 'OTHER';
}
