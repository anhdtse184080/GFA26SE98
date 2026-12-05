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
  CAD_FILES,
  type CadBlock,
  type CadDrawing,
  type CadFiles,
  type CadLayoutChange,
  type CadScene,
} from '../../common/ports/cad-files.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import type { UploadedFileData } from '../../common/upload/single-file-upload.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import { DesignRoomsService } from './design-rooms.service.js';
import {
  DEFAULT_WALL_HEIGHT,
  DesignUploadsService,
  DXF_CONTENT_TYPE,
  invalidDxfFile,
  layoutLockedInProducts,
} from './design-uploads.service.js';
import {
  DesignVersionsRepository,
  type NewVersionAsset,
  type NewVersionElement,
} from './design-versions.repository.js';
import { copyElement, DesignsService } from './designs.service.js';
import {
  DesignElement,
  type DesignElementType,
} from './entities/design-element.entity.js';
import {
  DesignVersion,
  type FloorScene,
  type SceneJson,
} from './entities/design-version.entity.js';
import {
  type AcceptedLayoutChange,
  type DraftLayoutChange,
  type DroppedDraftChange,
  type IgnoredLayoutChange,
  type IgnoredLayoutReason,
  RoomEditDraft,
  type RoomDraftStatus,
} from './entities/room-edit-draft.entity.js';
import { detectLayoutChanges, LAYOUT_EPSILON } from './layout-changes.js';
import { RoomEditDraftsRepository } from './room-edit-drafts.repository.js';

/** Món đọc từ INSERT ở layer đồ (FURNITURE, LIGHTING, WALL-ITEM → DECOR): bỏ khỏi `room-file` nếu ngoài phòng. */
const ROOM_FILE_ELEMENT_TYPES: ReadonlySet<DesignElementType> = new Set([
  'FURNITURE',
  'LIGHTING',
  'DECOR',
]);

export interface RoomDraftUploadResult {
  accepted: AcceptedLayoutChange[];
  ignored: IgnoredLayoutChange[];
  drafts: {
    roomId: string;
    roomName: string;
    changeCount: number;
    status: RoomDraftStatus;
  }[];
}

export interface DraftSourceFile {
  data: Buffer;
  fileName: string;
  contentType: string;
}

/** File DXF tổng đã dựng từ nháp (đã lưu lên storage, chưa ghi DB). */
export interface PreparedLayoutMerge {
  floors: {
    floorId: string;
    key: string;
    fileName: string;
    size: number;
    drawing: CadDrawing;
  }[];
  /** Handle ADD trong file Member → handle mới trong file tổng. */
  addedHandles: {
    draftId: string;
    fromHandle: string | null;
    handle: string;
  }[];
  /** Thay đổi không áp được (block không có trong file gốc, handle không còn). */
  skipped: {
    draftId: string;
    op: DraftLayoutChange['op'];
    handle: string | null;
    blockName: string;
    reason: string;
  }[];
  /** `updated_at` của nháp lúc dựng file: đổi trong lúc chờ → 409. */
  stamps: Map<string, number>;
}

/** Nội dung version mới khi gộp nháp có thay đổi vị trí. */
export interface MergedLayoutContent {
  sceneJson: SceneJson;
  elements: NewVersionElement[];
  assets: NewVersionAsset[];
  /** Id món ở version cha → chỉ số trong `elements` (món còn lại sau khi áp thay đổi). */
  indexOfParent: Map<string, number>;
}

/**
 * Member upload DXF theo phòng (DB_CONTEXT v12, §6 quy tắc 3): file Member sửa trong AutoCAD chỉ cập nhật nháp của các
 * phòng được giao (`layoutChanges`), không tạo version; Lead gộp nháp → file DXF tổng mới (sửa văn bản theo handle)
 * thành file của version mới. Tách khỏi `DesignRoomsService` / `DesignUploadsService` vì cả hai đã ~600 dòng.
 */
@Injectable()
export class DesignRoomUploadsService {
  private readonly logger = new Logger(DesignRoomUploadsService.name);

  constructor(
    private readonly drafts: RoomEditDraftsRepository,
    private readonly versions: DesignVersionsRepository,
    private readonly designs: DesignsService,
    private readonly rooms: DesignRoomsService,
    private readonly uploads: DesignUploadsService,
    private readonly projects: ProjectsService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(CAD_FILES) private readonly cad: CadFiles,
  ) {}

  // ---------- Member upload ----------

  /**
   * Đọc file DXF Member sửa, so với file của version hiện tại theo handle (chỉ INSERT ở layer đồ), nhận thay đổi nằm
   * trong phòng được giao vào nháp từng phòng (thay `layoutChanges`, giữ đổi mẫu, về DRAFT); phần còn lại trả ở
   * `ignored`. Không nhận được thay đổi nào → không đụng nháp. Chỉ dùng ở bước mặt bằng (dự án IN_DESIGN, bản LAYOUT_2D):
   * bước chọn sản phẩm chỉ đổi món trên web → `LAYOUT_LOCKED_IN_PRODUCTS`. Tường / cửa đổi (so có sai số) → `ignored`
   * `STRUCTURE_LEAD_ONLY` (tường, cửa theo khảo sát). Member: món ngoài phòng được giao bị xóa khỏi file (vd file tải
   * từ `downloadRoomFile`) → bỏ qua im lặng, không vào `ignored`.
   * @throws ForbiddenError `ROOM_NOT_ASSIGNED`
   * @throws RequestValidationError file không phải DXF, thiếu / sai `floorId`
   * @throws NotFoundError `DESIGN_FILE_NOT_FOUND`
   * @throws ConflictError `VERSION_NOT_CURRENT`
   * @throws BusinessRuleError `LAYOUT_LOCKED_IN_PRODUCTS` | `PROJECT_CLOSED` | `PROJECT_NOT_IN_DESIGN` | `DXF_UNITS_MISMATCH`
   */
  async uploadToDrafts(
    versionId: string,
    actor: AuthUser,
    file: UploadedFileData,
    floorId?: string,
  ): Promise<RoomDraftUploadResult> {
    const { version, project } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    // Bước chọn sản phẩm chỉ đổi món (đổi mẫu trên web), không dời / thêm / xóa đồ qua DXF.
    if (project.status === 'PRODUCT_SELECTION') {
      throw layoutLockedInProducts(project.status);
    }
    // kiểm sớm (bản hiện tại, giai đoạn mặt bằng) để không đọc file vô ích; kiểm lại khi ghi nháp
    await this.uow.run(() => this.rooms.lockDraftableVersion(versionId, actor));
    const access = await this.projects.getProjectAccess(project, actor);
    if (!access.roomIds.length) throw this.roomNotAssigned(null);
    const asset = await this.drawingOf(version.id, floorId);
    const scene = DesignVersion.sceneOf(version.sceneJson, asset.floorId);
    if (!scene) throw this.fileNotFound(version.id, asset.floorId);
    const uploaded = this.cad.readDxf(file.buffer, {
      wallHeight: scene.wallHeight ?? DEFAULT_WALL_HEIGHT,
    });
    if (!uploaded) throw invalidDxfFile('file');
    const base = await this.readDrawing(version.id, asset, scene.wallHeight);
    if (Math.abs(uploaded.scene.unitScale - scene.unitScale) > LAYOUT_EPSILON) {
      throw new BusinessRuleError(
        'DXF_UNITS_MISMATCH',
        'Đơn vị bản vẽ ($INSUNITS) khác file gốc: tải file của version hiện tại về rồi sửa',
        { expected: scene.unitScale, actual: uploaded.scene.unitScale },
      );
    }
    const elements = (await this.versions.findElements(version.id)).filter(
      (e) => e.floorId === asset.floorId,
    );
    const { accepted, ignored } = this.classify({
      floorId: asset.floorId,
      sceneJson: version.sceneJson,
      scene,
      base,
      uploaded,
      elements,
      assigned: new Set(access.roomIds),
      // Member thường upload lại file `room-file` (đã bỏ đồ phòng khác): món ngoài phòng bị xóa không phải thay đổi.
      skipOutsideDeletes: !access.isLead,
    });
    const publicAccepted = accepted.map((a) => a.summary);
    if (!accepted.length) {
      return { accepted: publicAccepted, ignored, drafts: [] };
    }

    const key = `projects/${project.id}/room-draft-uploads/${randomUUID()}.dxf`;
    const fileName = file.originalname.slice(0, 255) || 'room-draft.dxf';
    await this.storage.save(key, file.buffer, DXF_CONTENT_TYPE);
    let outcome: { draftIds: string[]; oldKeys: string[] };
    try {
      outcome = await this.uow.run(() =>
        this.writeDrafts(versionId, actor, {
          floorId: asset.floorId,
          scene,
          elements,
          accepted,
          ignored,
          key,
          fileName,
        }),
      );
    } catch (error) {
      await this.deleteQuietly(key);
      throw error;
    }
    for (const old of outcome.oldKeys) {
      if (!(await this.drafts.existsBySourceFileKey(old))) {
        await this.deleteQuietly(old);
      }
    }
    const saved = (await this.drafts.findByVersion(version.id)).filter((d) =>
      outcome.draftIds.includes(d.id),
    );
    return {
      accepted: publicAccepted,
      ignored,
      drafts: saved.map((d) => ({
        roomId: d.roomId,
        roomName: d.room?.name ?? '',
        changeCount:
          d.layoutChanges.length +
          d.changes.selections.length +
          d.changes.overrides.length,
        status: d.status,
      })),
    };
  }

  /**
   * File DXF của tầng để Member sửa phòng mình (`GET /design-versions/:id/room-file`): giữ nguyên tường, cửa, cửa sổ,
   * chữ (bối cảnh cả tầng), xóa INSERT ở layer đồ (FURNITURE, LIGHTING, WALL-ITEM) của món trên tầng thuộc phòng không
   * được giao (kể cả món chưa thuộc phòng nào). Xóa theo handle, các handle còn lại giữ nguyên nên upload lại qua
   * `uploadToDrafts` so khớp được (món bị xóa ở đây không tính là thay đổi). Lead nhận cả tầng, không lọc.
   * Tên file `layout-{nhãn}[-t{tầng}]-phong-cua-toi.dxf`.
   * @throws ForbiddenError `ROOM_NOT_ASSIGNED` (Member chưa được giao phòng nào)
   * @throws RequestValidationError `floorId` (version nhiều tầng mà không gửi, hoặc tầng không có bản vẽ)
   * @throws NotFoundError `DESIGN_VERSION_NOT_FOUND` | `PROJECT_NOT_FOUND` | `DESIGN_FILE_NOT_FOUND`
   * @throws BusinessRuleError `CONCEPT_NOT_SUPPORTED`
   */
  async downloadRoomFile(
    versionId: string,
    actor: AuthUser,
    floorId?: string,
  ): Promise<DraftSourceFile> {
    const { version, project } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    const access = await this.projects.getProjectAccess(project, actor);
    if (!access.isLead && !access.roomIds.length) {
      throw this.roomNotAssigned(null);
    }
    const asset = await this.drawingOf(version.id, floorId);
    const base = await this.storage.read(asset.fileKey);
    if (!base) throw this.fileNotFound(version.id, asset.floorId);
    let data = base;
    if (!access.isLead) {
      const mine = new Set(access.roomIds);
      const others = (await this.versions.findElements(version.id)).filter(
        (e) =>
          e.floorId === asset.floorId &&
          e.dxfHandle !== null &&
          ROOM_FILE_ELEMENT_TYPES.has(e.elementType) &&
          !(e.roomId !== null && mine.has(e.roomId)),
      );
      if (others.length) {
        const applied = this.cad.applyLayoutChanges(
          base,
          others.map((e): CadLayoutChange => ({
            op: 'DELETE',
            handle: e.dxfHandle,
            blockName: e.blockName ?? '',
            insert: { x: 0, y: 0 },
            rotation: 0,
            scale: { x: 1, y: 1 },
            layer: '',
          })),
        );
        if (!applied) throw this.fileNotFound(version.id, asset.floorId);
        data = applied.data;
      }
    }
    return {
      data,
      contentType: DXF_CONTENT_TYPE,
      fileName: await this.designs.drawingFileName(
        versionId,
        actor,
        asset.floorId,
        '-phong-cua-toi',
      ),
    };
  }

  /**
   * File DXF gốc Member upload lần gần nhất cho nháp của phòng. Chỉ Lead và chủ nháp.
   * @throws NotFoundError `ROOM_DRAFT_NOT_FOUND` | `ROOM_DRAFT_FILE_NOT_FOUND`
   * @throws ForbiddenError `ROOM_NOT_ASSIGNED`
   */
  async downloadSourceFile(
    versionId: string,
    roomId: string,
    actor: AuthUser,
  ): Promise<DraftSourceFile> {
    const { project } = await this.designs.getAccessibleDrawingVersion(
      versionId,
      actor,
    );
    const draft = await this.drafts.findByVersionAndRoom(versionId, roomId);
    if (!draft) {
      throw new NotFoundError(
        'ROOM_DRAFT_NOT_FOUND',
        'Phòng này chưa có bản nháp',
        { designVersionId: versionId, roomId },
      );
    }
    if (
      !this.projects.isProjectLead(project, actor) &&
      draft.designerId !== actor.id
    ) {
      throw this.roomNotAssigned(roomId);
    }
    const data = draft.sourceFileKey
      ? await this.storage.read(draft.sourceFileKey)
      : null;
    if (!data) {
      throw new NotFoundError(
        'ROOM_DRAFT_FILE_NOT_FOUND',
        'Nháp này chưa có file DXF upload',
        { designVersionId: versionId, roomId },
      );
    }
    return {
      data,
      fileName: draft.sourceFileName ?? 'room-draft.dxf',
      contentType: DXF_CONTENT_TYPE,
    };
  }

  /**
   * Bỏ nháp của phòng (cả đổi mẫu lẫn thay đổi vị trí từ DXF), chỉ trên version hiện tại của giai đoạn. Chủ nháp hoặc
   * Lead. Commit xong xóa file DXF Member upload nếu không còn nháp nào giữ.
   * @throws NotFoundError `ROOM_DRAFT_NOT_FOUND`
   * @throws ForbiddenError `ROOM_NOT_ASSIGNED`
   * @throws ConflictError `VERSION_NOT_CURRENT`
   * @throws BusinessRuleError `PROJECT_CLOSED` | `PROJECT_NOT_IN_PRODUCT_SELECTION` | `PROJECT_NOT_IN_DESIGN`
   */
  async deleteDraft(
    versionId: string,
    roomId: string,
    actor: AuthUser,
  ): Promise<void> {
    const sourceKey = await this.uow.run(async () => {
      const { version, project } = await this.rooms.lockDraftableVersion(
        versionId,
        actor,
      );
      const draft = await this.drafts.findByVersionAndRoom(version.id, roomId);
      if (!draft) {
        throw new NotFoundError(
          'ROOM_DRAFT_NOT_FOUND',
          'Phòng này chưa có bản nháp',
          { designVersionId: versionId, roomId },
        );
      }
      if (
        draft.designerId !== actor.id &&
        !this.projects.isProjectLead(project, actor)
      ) {
        throw this.roomNotAssigned(roomId);
      }
      await this.drafts.remove([draft.id]);
      return draft.sourceFileKey;
    });
    if (sourceKey) await this.cleanupSourceFiles([sourceKey]);
  }

  // ---------- Gộp (Lead Merge & save) ----------

  /**
   * Dựng file DXF tổng cho từng tầng có thay đổi vị trí trong các nháp `draftIds` của `parent` và lưu lên storage
   * (ngoài transaction). Không nháp nào có thay đổi vị trí → `null`. Nháp sai sẽ được `mergeDrafts` báo lỗi sau.
   * @throws NotFoundError `DESIGN_FILE_NOT_FOUND`
   */
  async prepareLayoutMerge(
    parent: DesignVersion,
    draftIds: readonly string[],
  ): Promise<PreparedLayoutMerge | null> {
    const drafts = (await this.drafts.findByIds([...new Set(draftIds)])).filter(
      (d) => d.designVersionId === parent.id && d.layoutChanges.length,
    );
    if (!drafts.length) return null;
    const changes = drafts.flatMap((d) =>
      d.layoutChanges.map((c) => ({ draftId: d.id, c })),
    );
    const prepared: PreparedLayoutMerge = {
      floors: [],
      addedHandles: [],
      skipped: [],
      stamps: new Map(drafts.map((d) => [d.id, d.updatedAt.getTime()])),
    };
    try {
      for (const floorId of new Set(changes.map((x) => x.c.floorId))) {
        const onFloor = changes.filter((x) => x.c.floorId === floorId);
        const asset = await this.drawingOf(parent.id, floorId);
        const baseData = await this.storage.read(asset.fileKey);
        const applied = baseData
          ? this.cad.applyLayoutChanges(
              baseData,
              onFloor.map((x) => x.c),
            )
          : null;
        const scene = DesignVersion.sceneOf(parent.sceneJson, floorId);
        const drawing = applied
          ? this.cad.readDxf(applied.data, {
              wallHeight: scene?.wallHeight ?? DEFAULT_WALL_HEIGHT,
            })
          : null;
        if (!applied || !drawing) throw this.fileNotFound(parent.id, floorId);
        for (const a of applied.addedHandles) {
          prepared.addedHandles.push({
            draftId: onFloor[a.index].draftId,
            fromHandle: onFloor[a.index].c.handle,
            handle: a.handle,
          });
        }
        for (const s of applied.skipped) {
          const { draftId, c } = onFloor[s.index];
          prepared.skipped.push({
            draftId,
            op: c.op,
            handle: c.handle,
            blockName: c.blockName,
            reason: s.reason,
          });
        }
        const key = `projects/${parent.projectId}/design-versions/${randomUUID()}.dxf`;
        await this.storage.save(key, applied.data, DXF_CONTENT_TYPE);
        prepared.floors.push({
          floorId,
          key,
          fileName: asset.fileName,
          size: applied.data.length,
          drawing,
        });
      }
    } catch (error) {
      await this.discard(prepared);
      throw error;
    }
    return prepared;
  }

  /** Sau khi gộp (nháp đã xóa): xóa file DXF Member upload không còn nháp nào giữ. Gọi sau commit. */
  cleanupSourceFiles(keys: readonly string[]): Promise<void> {
    return this.uploads.cleanupSourceFiles(keys);
  }

  /** Xóa các file tổng đã lưu khi gộp không thành công. */
  async discard(prepared: PreparedLayoutMerge | null): Promise<void> {
    for (const f of prepared?.floors ?? []) await this.deleteQuietly(f.key);
  }

  /**
   * Gọi trong transaction gộp, sau `mergeDrafts`: nháp đổi từ lúc dựng file → 409.
   * @throws ConflictError `ROOM_DRAFT_CHANGED`
   */
  assertDraftsUnchanged(
    prepared: PreparedLayoutMerge,
    drafts: readonly RoomEditDraft[],
  ): void {
    this.rooms.assertDraftsUnchanged(prepared.stamps, drafts);
  }

  /**
   * Nội dung version mới từ file tổng (gọi trong transaction): tầng có file mới đọc lại món + scene (nối phòng như
   * upload; món khớp `(floor_id, dxf_handle)` giữ sản phẩm đã chọn và overrides), tầng khác chép từ bản cha.
   */
  async buildMergedContent(
    project: Project,
    parent: DesignVersion,
    prepared: PreparedLayoutMerge,
    actorId: string,
  ): Promise<MergedLayoutContent> {
    const uploadedFloors = new Set(prepared.floors.map((f) => f.floorId));
    const parentElements = await this.versions.findElements(parent.id);
    const plan = DesignVersion.planFloors(
      { sceneJson: parent.sceneJson, elements: parentElements },
      uploadedFloors,
    );
    const previous = DesignElement.indexByKey(plan.replacedElements);
    const scenes = new Map<string, FloorScene>();
    const elements: NewVersionElement[] = plan.keptElements.map((e) =>
      copyElement(e),
    );
    const indexOfParent = new Map(
      plan.keptElements.map((e, i) => [e.id, i] as const),
    );
    for (const f of prepared.floors) {
      const attached = await this.rooms.attachRooms(
        project.requireApartmentId(),
        f.floorId,
        f.drawing,
        DesignVersion.sceneOf(parent.sceneJson, f.floorId)?.rooms ?? [],
      );
      const categories = await this.uploads.resolveCategories(f.drawing.blocks);
      scenes.set(f.floorId, {
        floorId: f.floorId,
        scene: {
          ...f.drawing.scene,
          rooms: attached.rooms,
          warnings: [
            ...f.drawing.scene.warnings,
            ...categories.warnings,
            ...attached.warnings,
          ],
        },
      });
      const start = elements.length;
      elements.push(
        ...this.uploads.toElements(
          f.drawing.blocks,
          f.floorId,
          categories.byBlockName,
          previous,
          parent.versionType === 'RENDER_3D', // Layout không có sản phẩm đã chọn
          attached.roomIds,
        ),
      );
      for (let i = start; i < elements.length; i++) {
        const key = DesignElement.keyOf(elements[i]);
        const source = key ? previous.get(key) : undefined;
        if (source) indexOfParent.set(source.id, i);
      }
    }
    const keptFloorIds = new Set(plan.keptFloors.map((f) => f.floorId));
    return {
      sceneJson: {
        floors: (parent.sceneJson?.floors ?? []).map(
          (f) => scenes.get(f.floorId) ?? f,
        ),
      },
      elements,
      assets: [
        ...(await this.designs.drawingCopies(parent.id, keptFloorIds)),
        ...prepared.floors.map((f) => ({
          projectId: project.id,
          floorId: f.floorId,
          assetType: 'DRAWING_2D' as const,
          fileKey: f.key,
          fileName: f.fileName,
          mimeType: DXF_CONTENT_TYPE,
          sizeBytes: String(f.size),
          uploadedById: actorId,
        })),
      ],
      indexOfParent,
    };
  }

  // ---------- Private ----------

  /**
   * So file Member với file gốc theo handle, chỉ INSERT ở layer đồ (FURNITURE, LIGHTING, WALL-ITEM).
   * Phòng cũ của món lấy từ `design_elements.room_id` của version; điểm mới tìm theo `boundary` (đồ treo tường:
   * phòng gần nhất trong bề dày tường, tường chung mơ hồ → `UNKNOWN_ROOM`). Tường / cửa đổi → `STRUCTURE_LEAD_ONLY`.
   * `skipOutsideDeletes` (Member): món ngoài phòng được giao (hoặc chưa thuộc phòng nào) bị xóa → bỏ qua im lặng (file
   * `room-file` đã bỏ sẵn các món đó), không vào `ignored`; thêm / dời ngoài phòng vẫn vào `ignored`.
   */
  private classify(input: {
    floorId: string;
    sceneJson: SceneJson | null;
    scene: CadScene;
    base: CadDrawing;
    uploaded: CadDrawing;
    elements: readonly DesignElement[];
    assigned: ReadonlySet<string>;
    skipOutsideDeletes: boolean;
  }): {
    accepted: {
      roomId: string;
      change: DraftLayoutChange;
      summary: AcceptedLayoutChange;
    }[];
    ignored: IgnoredLayoutChange[];
  } {
    const { floorId, scene, base, uploaded, assigned } = input;
    const nameOf = new Map(
      scene.rooms.flatMap((r) =>
        r.roomId ? [[r.roomId, r.name] as const] : [],
      ),
    );
    const blockNames = new Set(base.blockNames);
    const accepted: {
      roomId: string;
      change: DraftLayoutChange;
      summary: AcceptedLayoutChange;
    }[] = [];
    const ignored: IgnoredLayoutChange[] = [];
    const ignore = (
      b: CadBlock,
      reason: IgnoredLayoutReason,
      roomName: string | null,
    ) =>
      ignored.push({
        handle: b.handle,
        blockName: b.blockName,
        roomName,
        reason,
      });
    const accept = (op: DraftLayoutChange['op'], b: CadBlock, roomId: string) =>
      accepted.push({
        roomId,
        change: {
          op,
          floorId,
          handle: b.handle,
          blockName: b.blockName,
          layer: b.layer,
          insert: { x: b.insert.x, y: b.insert.y },
          rotation: b.rotationDeg,
          scale: { x: b.xScale, y: b.yScale },
          at: { x: b.x, y: b.y },
        },
        summary: {
          op,
          handle: b.handle,
          blockName: b.blockName,
          roomId,
          roomName: nameOf.get(roomId) ?? '',
        },
      });

    for (const { op, block: b, oldRoomId: old, next } of detectLayoutChanges({
      floorId,
      sceneJson: input.sceneJson,
      wallThickness: scene.wallThickness,
      base,
      uploaded,
      elements: input.elements,
    })) {
      if (
        op === 'DELETE' &&
        input.skipOutsideDeletes &&
        (!old || !assigned.has(old))
      ) {
        continue;
      }
      if (op !== 'DELETE' && !blockNames.has(b.blockName)) {
        ignore(b, 'BLOCK_NOT_IN_BASE', null);
      } else if (op === 'ADD') {
        if (!next?.roomId) ignore(b, 'UNKNOWN_ROOM', null);
        else if (!assigned.has(next.roomId)) {
          ignore(b, 'OUTSIDE_ASSIGNED_ROOMS', next.name);
        } else accept('ADD', b, next.roomId);
      } else if (!old) ignore(b, 'UNKNOWN_ROOM', null);
      else if (!assigned.has(old)) {
        ignore(b, 'OUTSIDE_ASSIGNED_ROOMS', nameOf.get(old) ?? null);
      } else if (op === 'DELETE') accept('DELETE', b, old);
      else if (!next?.roomId) ignore(b, 'UNKNOWN_ROOM', null);
      else if (!assigned.has(next.roomId)) {
        ignore(b, 'MOVED_OUT_OF_ROOM', next.name);
      } else accept('MOVE', b, next.roomId);
    }

    // Tường, cửa: theo khảo sát, không sửa qua nháp. So với file gốc vừa đọc lại (scene_json qua JSONB đổi thứ tự khóa),
    // có sai số (AutoCAD lưu lại file lệch vài số lẻ).
    const diff = DesignVersion.structureChanges(base.scene, uploaded.scene);
    if (diff.wallsChanged) {
      ignored.push({
        handle: null,
        blockName: null,
        roomName: null,
        reason: 'STRUCTURE_LEAD_ONLY',
      });
    }
    for (const o of diff.changedOpenings) {
      ignored.push({
        handle: o.handle,
        blockName: o.blockName,
        roomName: null,
        reason: 'STRUCTURE_LEAD_ONLY',
      });
    }
    return { accepted, ignored };
  }

  /** Phần chạy trong transaction của `uploadToDrafts`: ghi nháp các phòng được giao trên tầng; trả id nháp + file cũ. */
  private async writeDrafts(
    versionId: string,
    actor: AuthUser,
    input: {
      floorId: string;
      scene: CadScene;
      elements: readonly DesignElement[];
      accepted: {
        roomId: string;
        change: DraftLayoutChange;
        summary: AcceptedLayoutChange;
      }[];
      ignored: IgnoredLayoutChange[];
      key: string;
      fileName: string;
    },
  ): Promise<{ draftIds: string[]; oldKeys: string[] }> {
    const { version, project } = await this.rooms.lockDraftableVersion(
      versionId,
      actor,
    );
    const access = await this.projects.getProjectAccess(project, actor);
    const assigned = new Set(access.roomIds);
    if (!assigned.size) throw this.roomNotAssigned(null);
    const deleted = new Set(
      input.accepted.flatMap((a) =>
        a.change.op === 'DELETE' && a.change.handle ? [a.change.handle] : [],
      ),
    );
    const elementById = new Map(input.elements.map((e) => [e.id, e]));
    const roomIds = input.scene.rooms.flatMap((r) =>
      r.roomId && assigned.has(r.roomId) ? [r.roomId] : [],
    );
    const uploadedAt = this.clock.now().toISOString();
    const draftIds: string[] = [];
    const oldKeys: string[] = [];
    for (const roomId of roomIds) {
      const mine = input.accepted.filter((a) => a.roomId === roomId);
      const existing = await this.drafts.findByVersionAndRoom(
        version.id,
        roomId,
      );
      if (!existing && !mine.length) continue;
      const draft = existing ?? new RoomEditDraft();
      const prior = existing?.changes ?? {
        selections: [],
        overrides: [],
        addressedCommentIds: [],
        droppedChanges: [],
      };
      // đổi mẫu / overrides của món bị xóa trong file → bỏ (ghi droppedChanges)
      const dropped: DroppedDraftChange[] = [];
      const keep = <
        T extends { elementId: string; baseProductId: string | null },
      >(
        list: T[],
        kind: 'SELECTION' | 'OVERRIDES',
        productOf: (c: T) => string | null,
      ) =>
        list.filter((c) => {
          const e = elementById.get(c.elementId);
          if (!e?.dxfHandle || !deleted.has(e.dxfHandle)) return true;
          dropped.push({
            kind,
            elementId: c.elementId,
            floorId: e.floorId,
            dxfHandle: e.dxfHandle,
            productId: productOf(c),
            baseProductId: c.baseProductId,
            currentProductId: e.selection?.productId ?? null,
            reason: 'ELEMENT_REMOVED',
          });
          return false;
        });
      Object.assign(draft, {
        designVersionId: version.id,
        roomId,
        designerId: existing?.designerId ?? actor.id,
        status: draft.status ?? 'DRAFT',
        sourceFileKey: input.key,
        sourceFileName: input.fileName,
        changes: {
          ...prior,
          selections: keep(prior.selections, 'SELECTION', (c) => c.productId),
          overrides: keep(prior.overrides, 'OVERRIDES', () => null),
          droppedChanges: [...prior.droppedChanges, ...dropped],
          layoutChanges: mine.map((a) => a.change),
          lastUpload: {
            uploadedAt,
            fileName: input.fileName,
            accepted: mine.map((a) => a.summary),
            ignored: input.ignored,
          },
        },
      });
      draft.backToDraft();
      if (existing?.sourceFileKey && existing.sourceFileKey !== input.key) {
        oldKeys.push(existing.sourceFileKey);
      }
      draftIds.push((await this.drafts.save(draft)).id);
    }
    return { draftIds, oldKeys };
  }

  /**
   * File DXF của một tầng của version. Version nhiều tầng mà không gửi `floorId` → 400.
   * @throws RequestValidationError `floorId` @throws NotFoundError `DESIGN_FILE_NOT_FOUND`
   */
  private async drawingOf(versionId: string, floorId?: string) {
    const drawings = await this.versions.findDrawings(versionId);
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
        ? drawings[0]
        : drawings.find((d) => d.floorId === floorId);
    if (!asset?.floorId) {
      if (floorId !== undefined && drawings.length) {
        throw new RequestValidationError([
          {
            field: 'floorId',
            errors: ['Tầng không có bản vẽ trong version này'],
          },
        ]);
      }
      throw this.fileNotFound(versionId, floorId ?? null);
    }
    return asset as typeof asset & { floorId: string };
  }

  private async readDrawing(
    versionId: string,
    asset: { fileKey: string; floorId: string },
    wallHeight: number,
  ): Promise<CadDrawing> {
    const data = await this.storage.read(asset.fileKey);
    const drawing = data ? this.cad.readDxf(data, { wallHeight }) : null;
    if (!drawing) throw this.fileNotFound(versionId, asset.floorId);
    return drawing;
  }

  private fileNotFound(
    versionId: string,
    floorId: string | null,
  ): NotFoundError {
    return new NotFoundError(
      'DESIGN_FILE_NOT_FOUND',
      'Version chưa có file bản vẽ của tầng này',
      { designVersionId: versionId, floorId },
    );
  }

  private roomNotAssigned(roomId: string | null): ForbiddenError {
    return new ForbiddenError(
      'ROOM_NOT_ASSIGNED',
      'Chỉ sửa được món trong phòng được giao cho bạn',
      { roomId, elementId: null },
    );
  }

  private async deleteQuietly(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(
        `Không xóa được file ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
