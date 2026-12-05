import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  ConflictError,
  NotFoundError,
  RequestValidationError,
} from '../../common/errors/index.js';
import {
  CAD_FILES,
  type CadBlock,
  type CadDrawing,
  type CadFiles,
  type CadLayerKind,
  type CadLayoutChange,
} from '../../common/ports/cad-files.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import type { UploadedFileData } from '../../common/upload/single-file-upload.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ApartmentsService } from '../apartments/apartments.service.js';
import {
  DEFAULT_FLOOR_HEIGHT_MM,
  Floor,
} from '../apartments/entities/floor.entity.js';
import { CatalogService } from '../catalog/catalog.service.js';
import {
  ContractsService,
  type StageReview,
} from '../contracts/contracts.service.js';
import { ProductsService } from '../products/products.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import { DesignCommentsService } from './design-comments.service.js';
import { DesignRoomsService } from './design-rooms.service.js';
import {
  DesignVersionsRepository,
  type NewVersionAsset,
  type NewVersionElement,
} from './design-versions.repository.js';
import {
  copyElement,
  DesignsService,
  selectionData,
  stageMilestoneOf,
  type VersionDetail,
} from './designs.service.js';
import {
  DesignElement,
  type DesignElementType,
} from './entities/design-element.entity.js';
import {
  DesignVersion,
  type DesignVersionType,
  type FloorScene,
  type RevisionType,
} from './entities/design-version.entity.js';
import type { PreparedLayoutMerge } from './design-room-uploads.service.js';
import { detectLayoutChanges } from './layout-changes.js';
import { RoomEditDraftsRepository } from './room-edit-drafts.repository.js';

export const MAX_DXF_BYTES = 20 * 1024 * 1024;
/** Số file DXF tối đa trong một lần upload (mỗi tầng một file). */
export const MAX_DXF_FILES = 10;
export const DXF_CONTENT_TYPE = 'application/dxf';
export const DEFAULT_WALL_HEIGHT = 2.7;
const LAYOUT: DesignVersionType = 'LAYOUT_2D';
const DXF_HANDLE_MAX_LENGTH = 16;

/** Layer của block → `design_elements.element_type` (DB_CONTEXT §4.5). */
const ELEMENT_TYPE_BY_LAYER: Readonly<Record<CadLayerKind, DesignElementType>> =
  {
    FURNITURE: 'FURNITURE',
    LIGHTING: 'LIGHTING',
    WALL_ITEM: 'DECOR',
  };

/** Tối đa số handle cửa trả về trong `details.changedHandles` của `STRUCTURE_CHANGED`. */
const MAX_CHANGED_HANDLES = 20;

/**
 * Bước chọn sản phẩm (dự án PRODUCT_SELECTION) chỉ đổi món: không upload DXF (cả Lead lẫn Member theo phòng).
 * Tường / cửa theo khảo sát; muốn sửa mặt bằng thì khách mở lại một bản 2D.
 */
export function layoutLockedInProducts(status: string): BusinessRuleError {
  return new BusinessRuleError(
    'LAYOUT_LOCKED_IN_PRODUCTS',
    'Bước chọn sản phẩm chỉ đổi món; muốn sửa mặt bằng hãy để khách mở lại bản 2D',
    { status },
  );
}

/** Dùng cả ở interceptor upload (multer chặn file quá 20 MB). */
export function invalidDxfFile(field = 'files'): RequestValidationError {
  return new RequestValidationError([
    {
      field,
      errors: ['file phải là bản vẽ DXF dạng text (AutoCAD), tối đa 20 MB'],
    },
  ]);
}

/** Tầng của một file: tầng có sẵn (`floorId`) hoặc tầng mới (`level` + `name`, `floorHeightMm` mặc định 3000). */
export interface FloorTarget {
  floorId?: string;
  level?: number;
  name?: string;
  floorHeightMm?: number;
}

export interface UploadLayoutInput {
  title: string;
  description: string | null;
  revisionType: RevisionType | null;
  wallHeight?: number;
  /** Cùng thứ tự với `files`. Không gửi = upload kiểu cũ: đúng 1 file cho tầng thấp nhất. */
  floors?: FloorTarget[];
  /** Comment gốc Designer đánh dấu "đã xử lý ở" version mới (trong cùng transaction). */
  addressedCommentIds: string[];
  /**
   * Nháp phòng READY của bản hiện tại (Member upload DXF) gộp luôn vào version mới: thay đổi vị trí áp lên file Lead
   * (phòng Member đã giữ như bản trước), nháp bị xóa. Không gửi / rỗng = upload như cũ.
   */
  roomDraftIds?: string[];
}

/** File nhận được: field `files` (nhiều tầng) và/hoặc field `file` (kiểu cũ, một tầng). */
export interface UploadedDxfFiles {
  files: UploadedFileData[];
  file?: UploadedFileData;
}

/**
 * Thay đổi trong file Lead upload bị bỏ qua vì nằm trong phòng đang giao cho Member (món trong phòng đó giữ như bản
 * trước). `op`, `handle`, `blockName` theo file Lead: ADD = món Lead thêm, MOVE = món Lead dời / đổi, DELETE = món Lead xóa.
 */
export interface MemberRoomIgnoredChange {
  floorId: string;
  roomId: string;
  roomName: string;
  memberId: string;
  memberName: string;
  op: 'ADD' | 'MOVE' | 'DELETE';
  handle: string | null;
  blockName: string;
  reason: 'ROOM_ASSIGNED_TO_MEMBER';
}

/** Kết quả áp nháp Member lên file: handle mới của món ADD, thay đổi không áp được (như gộp qua edits). */
export type DraftLayoutMerge = Pick<
  PreparedLayoutMerge,
  'addedHandles' | 'skipped'
>;

/** Kết quả upload: chi tiết version mới + thay đổi bị bỏ qua ở phòng của Member + nháp đã gộp. */
export type LayoutUploadResult = VersionDetail & {
  ignoredChanges: MemberRoomIgnoredChange[];
  /** Nháp Member đã gộp vào version mới (đã xóa); rỗng khi không gửi `roomDraftIds`. */
  mergedDraftIds: string[];
  /** Không gửi `roomDraftIds` → null. */
  layoutMerge: DraftLayoutMerge | null;
};

/** Nháp đã áp lên file (ngoài transaction), kiểm lại trong transaction. */
interface AppliedDrafts extends DraftLayoutMerge {
  draftIds: string[];
  /** `updated_at` của nháp lúc áp: đổi trong lúc chờ → 409 `ROOM_DRAFT_CHANGED`. */
  stamps: Map<string, number>;
}

/** File đã đọc của một tầng (chưa tra danh mục). `data` là nội dung sẽ lưu: file gốc, hoặc file tổng đã giữ phòng Member. */
interface ReadFloorDrawing {
  target: { floor: Floor } | { newFloor: Omit<FloorTarget, 'floorId'> };
  file: UploadedFileData;
  data: Buffer;
  drawing: CadDrawing;
}

/** Một file đã đọc, kèm tầng đích (tầng mới thì chưa có id). */
interface FloorDrawing extends ReadFloorDrawing {
  categories: Map<string, string | null>;
  categoryWarnings: string[];
  key: string;
}

/**
 * Core 3 – Designer upload DXF mặt bằng theo tầng (DB_CONTEXT v8, §6 quy tắc 6, 7): mỗi file là một tầng
 * (có sẵn, hoặc tạo mới), một lần upload = một version `LAYOUT_2D` cho cả nhà, chỉ khi dự án IN_DESIGN. Tường và cửa
 * lấy theo khảo sát: bước mặt bằng chỉ sắp xếp / thêm / di chuyển đồ (từ bản thứ hai, tường / cửa khác bản trước →
 * `STRUCTURE_CHANGED`); bước chọn sản phẩm chỉ đổi món, không upload DXF (`LAYOUT_LOCKED_IN_PRODUCTS`).
 * Tầng không upload thì chép scene, món và file từ bản trước. Nhận lại món theo khóa `(floor_id, dxf_handle)`.
 * Tách khỏi `DesignsService` (~600 dòng).
 */
@Injectable()
export class DesignUploadsService {
  private readonly logger = new Logger(DesignUploadsService.name);

  constructor(
    private readonly versions: DesignVersionsRepository,
    private readonly designs: DesignsService,
    private readonly comments: DesignCommentsService,
    private readonly rooms: DesignRoomsService,
    private readonly apartments: ApartmentsService,
    private readonly projects: ProjectsService,
    private readonly catalog: CatalogService,
    private readonly products: ProductsService,
    private readonly contracts: ContractsService,
    private readonly drafts: RoomEditDraftsRepository,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(CAD_FILES) private readonly cad: CadFiles,
  ) {}

  /**
   * Designer của dự án (IN_DESIGN) upload DXF → version `LAYOUT_2D` (`UPLOAD`, SUBMITTED) + món + file `DRAWING_2D`
   * từng tầng; bản trước → SUPERSEDED, yêu cầu sửa đang mở của bản trước → RESOLVED, `addressedCommentIds` (comment
   * gốc OPEN đang hiện ở bản trước, kiểm trước khi lưu file và kiểm lại trong transaction) → ADDRESSED,
   * tạo tầng mới (một transaction). File lưu lên storage trước transaction; ghi DB lỗi thì xóa các file vừa lưu.
   * Bản LAYOUT_2D đầu tiên cần concept APPROVED (quy tắc 5), concept đó là `parent_version_id`.
   * Từ bản thứ hai: mỗi tầng upload đã có bản vẽ ở bản trước phải giữ nguyên tường / cửa (so với file của bản trước,
   * sai số 1 mm), không thì `STRUCTURE_CHANGED` (`details`: `floorId`, `wallsChanged`, `changedHandles` ≤ 20).
   * Mỗi phòng một người sửa: trên tầng đã có bản vẽ mà có phòng đang giao cho Member, thay đổi đồ của file Lead trong
   * phòng đó bị bỏ qua (món giữ như bản trước, nháp của Member không đụng) và trả ở `ignoredChanges`; thay đổi ở phòng
   * của Lead, phòng chưa giao, ngoài phòng vẫn nhận. File lưu cho tầng đó là file Lead đã trả phòng Member về như cũ.
   * `roomDraftIds`: nháp READY của bản hiện tại gộp luôn vào version này (thay vì gộp riêng qua edits): thay đổi vị trí
   * của nháp áp lên file Lead (tầng Lead không upload thì áp lên file bản trước), comment Member đánh dấu trong nháp →
   * ADDRESSED, nháp bị xóa; trả `mergedDraftIds` + `layoutMerge` (handle mới, thay đổi không áp được). Minor / Major do
   * Lead chọn như upload thường.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws RequestValidationError thiếu file, file không phải DXF, `floors` không khớp số file
   * @throws BadRequestError `INVALID_ADDRESSED_COMMENTS` (id sai, hoặc gửi kèm bản đầu của giai đoạn)
   *   | `INVALID_ROOM_DRAFTS` (nháp không có / không phải của bản hiện tại)
   * @throws NotFoundError `DESIGN_FILE_NOT_FOUND` (không đọc được file bản trước của tầng có phòng giao cho Member,
   *   hoặc của tầng có nháp đang gộp)
   * @throws BusinessRuleError `LAYOUT_LOCKED_IN_PRODUCTS` (dự án PRODUCT_SELECTION) | `PROJECT_NOT_IN_DESIGN`
   *   | `STAGE_ALREADY_APPROVED` | `REVISION_TYPE_REQUIRED` | `REVISION_TYPE_NOT_ALLOWED` | `REVISION_LIMIT_REACHED`
   *   | `FLOOR_NOT_IN_APARTMENT` | `DUPLICATE_FLOOR` | `CONCEPT_NOT_APPROVED` | `STRUCTURE_CHANGED`
   *   | `MEMBER_ROOMS_CHANGED` (hiếm: file Lead thiếu block / handle nên không trả được phòng Member về như cũ)
   *   | `ROOM_DRAFT_NOT_READY`
   * @throws ConflictError `DESIGN_VERSION_CONFLICT` | `FLOOR_LEVEL_EXISTS` | `ROOM_DRAFT_CHANGED` (nháp đổi trong lúc gộp)
   */
  async uploadLayout(
    projectId: string,
    actor: AuthUser,
    input: UploadLayoutInput,
    received: UploadedDxfFiles,
  ): Promise<LayoutUploadResult> {
    const project = await this.getUploadableProject(projectId, actor);
    const floors = await this.designs.apartmentFloors(project);
    // kiểm tra sớm để không lưu file vô ích; kiểm lại trong transaction (đã khóa các version của giai đoạn)
    const currentStage = await this.versions.findByStage(project.id, LAYOUT);
    const pairs = this.pairFilesWithFloors(
      input.floors,
      received,
      floors,
      new Set(
        (currentStage.at(-1)?.sceneJson?.floors ?? []).map((f) => f.floorId),
      ),
    );
    await this.designs.assertCanAddRevision(
      project.id,
      currentStage,
      this.designs.revisionTypeFor(currentStage, input.revisionType),
    );
    if (currentStage.length === 0) {
      await this.approvedConceptOf(project.id);
    }
    await this.comments.assertOpenRootsVisibleAt(
      input.addressedCommentIds,
      currentStage.at(-1) ?? null,
    );
    const read: ReadFloorDrawing[] = pairs.map(({ target, file, field }) => {
      const drawing = this.cad.readDxf(file.buffer, {
        wallHeight: input.wallHeight ?? DEFAULT_WALL_HEIGHT,
      });
      if (!drawing) throw invalidDxfFile(field);
      return { target, file, data: file.buffer, drawing };
    });
    const parent = currentStage.at(-1) ?? null;
    const bases = await this.baseDrawingsOf(parent, read);
    this.assertStructureUnchanged(parent, read, bases);
    const kept = await this.keepMemberRooms(project, parent, read, bases);
    const applied = input.roomDraftIds?.length
      ? await this.applyMemberDrafts(parent, read, floors, input.roomDraftIds)
      : null;
    const drawings: FloorDrawing[] = [];
    for (const r of read) {
      const categories = await this.resolveCategories(r.drawing.blocks);
      drawings.push({
        ...r,
        categories: categories.byBlockName,
        categoryWarnings: categories.warnings,
        key: `projects/${project.id}/design-versions/${randomUUID()}.dxf`,
      });
    }

    const saved: string[] = [];
    let created: {
      id: string;
      review: StageReview | null;
      sourceKeys: string[];
    };
    try {
      for (const d of drawings) {
        await this.storage.save(d.key, d.data, DXF_CONTENT_TYPE);
        saved.push(d.key);
      }
      created = await this.uow.run(() =>
        this.createUploadVersion(project, actor, input, drawings, floors, {
          parentId: parent?.id ?? null,
          memberRoomsKept: kept.checked,
          drafts: applied,
        }),
      );
    } catch (error) {
      for (const key of saved) await this.deleteFileQuietly(key);
      throw error;
    }
    await this.cleanupSourceFiles(created.sourceKeys);
    await this.contracts.notifyStageReview(
      project,
      created.review,
      input.title,
    );
    return {
      ...(await this.designs.getVersion(created.id, actor)),
      ignoredChanges: kept.ignored,
      mergedDraftIds: applied?.draftIds ?? [],
      layoutMerge: applied
        ? { addedHandles: applied.addedHandles, skipped: applied.skipped }
        : null,
    };
  }

  /** Sau khi gộp nháp (nháp đã xóa): xóa file DXF Member upload không còn nháp nào giữ. Gọi sau commit. */
  async cleanupSourceFiles(keys: readonly string[]): Promise<void> {
    for (const key of new Set(keys)) {
      if (!(await this.drafts.existsBySourceFileKey(key))) {
        await this.deleteFileQuietly(key);
      }
    }
  }

  // ---------- Private ----------

  /**
   * Dự án Designer upload được: chỉ IN_DESIGN (bản LAYOUT_2D). PRODUCT_SELECTION chỉ đổi món trên web.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `LAYOUT_LOCKED_IN_PRODUCTS` | `PROJECT_NOT_IN_DESIGN`
   */
  private async getUploadableProject(
    projectId: string,
    actor: AuthUser,
  ): Promise<Project> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    this.designs.assertProjectDesigner(project, actor);
    if (project.status === 'IN_DESIGN') return project;
    if (project.status === 'PRODUCT_SELECTION') {
      throw layoutLockedInProducts(project.status);
    }
    throw new BusinessRuleError(
      'PROJECT_NOT_IN_DESIGN',
      'Dự án không ở giai đoạn thiết kế mặt bằng',
      { status: project.status },
    );
  }

  /**
   * File của `parent` (bản LAYOUT_2D trước) cho từng tầng upload đã có bản vẽ ở `parent`, đọc lại bằng `CadFiles`
   * (khóa = floorId; không đọc được → `null`). Bản đầu (không có `parent`) và tầng mới → không có trong kết quả.
   */
  private async baseDrawingsOf(
    parent: DesignVersion | null,
    drawings: readonly ReadFloorDrawing[],
  ): Promise<Map<string, CadDrawing | null>> {
    const bases = new Map<string, CadDrawing | null>();
    if (parent?.versionType !== LAYOUT) return bases;
    const drawn = new Set(
      (parent.sceneJson?.floors ?? []).map((f) => f.floorId),
    );
    const assets = await this.versions.findDrawings(parent.id);
    for (const d of drawings) {
      if (!('floor' in d.target) || !drawn.has(d.target.floor.id)) continue;
      const floorId = d.target.floor.id;
      const asset = assets.find((a) => a.floorId === floorId);
      const data = asset ? await this.storage.read(asset.fileKey) : null;
      bases.set(
        floorId,
        data
          ? this.cad.readDxf(data, { wallHeight: d.drawing.scene.wallHeight })
          : null,
      );
    }
    return bases;
  }

  /**
   * Tường / cửa theo khảo sát: mỗi tầng upload đã có bản vẽ ở `parent` phải giữ nguyên tường và cửa so với file của
   * tầng đó ở `parent` (`bases`, sai số `STRUCTURE_TOLERANCE_M`). Bản đầu và tầng mới không kiểm; file gốc không đọc
   * được → bỏ qua (log cảnh báo).
   * @throws BusinessRuleError `STRUCTURE_CHANGED`
   */
  private assertStructureUnchanged(
    parent: DesignVersion | null,
    drawings: readonly ReadFloorDrawing[],
    bases: ReadonlyMap<string, CadDrawing | null>,
  ): void {
    for (const d of drawings) {
      if (!('floor' in d.target) || !bases.has(d.target.floor.id)) continue;
      const floorId = d.target.floor.id;
      const base = bases.get(floorId);
      if (!base) {
        this.logger.warn(
          `Không đọc được file DXF tầng ${floorId} của version ${parent?.id}: bỏ qua kiểm tra tường / cửa`,
        );
        continue;
      }
      const diff = DesignVersion.structureChanges(base.scene, d.drawing.scene);
      if (diff.wallsChanged || diff.changedOpenings.length) {
        throw new BusinessRuleError(
          'STRUCTURE_CHANGED',
          'Tường và cửa lấy theo khảo sát, không được thay đổi: bước mặt bằng chỉ sắp xếp, thêm, di chuyển đồ',
          {
            floorId,
            wallsChanged: diff.wallsChanged,
            changedHandles: diff.changedOpenings
              .flatMap((o) => (o.handle ? [o.handle] : []))
              .slice(0, MAX_CHANGED_HANDLES),
          },
        );
      }
    }
  }

  /**
   * Mỗi phòng một người sửa: với mỗi tầng upload đã có bản vẽ ở `parent` mà có phòng đang giao cho Member, so file Lead
   * với file của tầng ở `parent` (`detectLayoutChanges`, như Member upload theo phòng). Thay đổi chạm phòng của Member
   * (món ở phòng đó bị dời / đổi / xóa, món được thêm hoặc dời vào phòng đó) bị bỏ qua: trả ngược lại trên file Lead
   * (`applyLayoutChanges`: dời về chỗ cũ, xóa món thêm, thêm lại món bị xóa với handle cũ) để `d.data` / `d.drawing`
   * thành file tổng, món ở phòng Member giữ như bản trước nên nháp của Member vẫn khớp. Thay đổi ở phòng khác giữ nguyên
   * (kể cả block mới, chữ, món ngoài phòng). `checked` = có tầng đã kiểm (để kiểm bản trước không đổi trong transaction).
   * @throws NotFoundError `DESIGN_FILE_NOT_FOUND` (không đọc được file của tầng ở `parent`)
   * @throws BusinessRuleError `MEMBER_ROOMS_CHANGED` (file Lead thiếu block / handle nên không trả về được)
   */
  private async keepMemberRooms(
    project: Project,
    parent: DesignVersion | null,
    drawings: ReadFloorDrawing[],
    bases: ReadonlyMap<string, CadDrawing | null>,
  ): Promise<{ ignored: MemberRoomIgnoredChange[]; checked: boolean }> {
    const ignored: MemberRoomIgnoredChange[] = [];
    if (!parent || !bases.size) return { ignored, checked: false };
    const memberRooms = await this.projects.findMemberRoomAssignments(project);
    if (!memberRooms.size) return { ignored, checked: false };
    let checked = false;
    let elements: DesignElement[] | null = null;
    for (const d of drawings) {
      if (!('floor' in d.target) || !bases.has(d.target.floor.id)) continue;
      const floorId = d.target.floor.id;
      const scene = DesignVersion.sceneOf(parent.sceneJson, floorId);
      const nameOf = new Map(
        (scene?.rooms ?? []).flatMap((r) =>
          r.roomId ? [[r.roomId, r.name] as const] : [],
        ),
      );
      if (![...nameOf.keys()].some((id) => memberRooms.has(id))) continue;
      checked = true;
      const base = bases.get(floorId);
      if (!scene || !base) {
        throw new NotFoundError(
          'DESIGN_FILE_NOT_FOUND',
          'Không đọc được file bản vẽ của tầng ở bản trước nên không giữ được phòng đang giao cho Member',
          { designVersionId: parent.id, floorId },
        );
      }
      elements ??= await this.versions.findElements(parent.id);
      const reverts: CadLayoutChange[] = [];
      const skipped: MemberRoomIgnoredChange[] = [];
      for (const c of detectLayoutChanges({
        floorId,
        sceneJson: parent.sceneJson,
        wallThickness: scene.wallThickness,
        base,
        uploaded: d.drawing,
        elements: elements.filter((e) => e.floorId === floorId),
      })) {
        const nextRoom = c.next?.roomId ?? null;
        const roomId = [c.oldRoomId, nextRoom].find(
          (id): id is string => !!id && memberRooms.has(id),
        );
        if (!roomId) continue;
        const member = memberRooms.get(roomId)!;
        // trả ngược: ADD → xóa món Lead thêm; MOVE → về chỗ / block cũ; DELETE → thêm lại món cũ (giữ handle)
        const back = c.before ?? c.block;
        reverts.push({
          op: c.op === 'ADD' ? 'DELETE' : c.op === 'MOVE' ? 'MOVE' : 'ADD',
          handle: c.op === 'ADD' ? c.block.handle : back.handle,
          keepHandle: c.op === 'DELETE',
          blockName: back.blockName,
          layer: back.layer,
          insert: { x: back.insert.x, y: back.insert.y },
          rotation: back.rotationDeg,
          scale: { x: back.xScale, y: back.yScale },
        });
        skipped.push({
          floorId,
          roomId,
          roomName:
            nameOf.get(roomId) ??
            (roomId === nextRoom ? c.next?.name : null) ??
            '',
          memberId: member.designerId,
          memberName: member.designerName,
          op: c.op,
          handle: c.block.handle,
          blockName: c.block.blockName,
          reason: 'ROOM_ASSIGNED_TO_MEMBER',
        });
      }
      if (!reverts.length) continue;
      const applied = reverts.some((r) => !r.handle && r.op !== 'ADD')
        ? null
        : this.cad.applyLayoutChanges(d.data, reverts);
      const merged =
        applied && !applied.skipped.length
          ? this.cad.readDxf(applied.data, {
              wallHeight: d.drawing.scene.wallHeight,
            })
          : null;
      if (!applied || !merged) {
        throw new BusinessRuleError(
          'MEMBER_ROOMS_CHANGED',
          'File upload sửa đồ trong phòng đang giao cho Member mà không trả về như cũ được (file thiếu block hoặc handle): gộp nháp của Member trước, hoặc giao phòng lại cho chính mình',
          {
            floorId,
            rooms: [...new Set(skipped.map((s) => s.roomId))].map((id) => ({
              roomId: id,
              name: nameOf.get(id) ?? null,
            })),
          },
        );
      }
      d.data = applied.data;
      d.drawing = merged;
      ignored.push(...skipped);
    }
    return { ignored, checked };
  }

  /**
   * Gộp nháp READY của Member vào lần upload (ngoài transaction, sau `keepMemberRooms`, chưa lưu file). Kiểm nháp như
   * gộp qua edits (`mergeDrafts`: thuộc bản hiện tại, READY). `layoutChanges` của từng tầng áp lên file Lead của tầng
   * đó (phòng Member đã giữ như bản trước nên handle trong nháp vẫn khớp); tầng Lead không upload mà nháp có thay
   * đổi → áp lên file tầng đó của bản trước và thêm vào `drawings` như một tầng được upload. Thay đổi không áp được
   * (handle / block không còn) trả ở `skipped`, như edits.
   * @throws BadRequestError `INVALID_ROOM_DRAFTS` (nháp không có, hoặc không phải của bản hiện tại)
   * @throws BusinessRuleError `ROOM_DRAFT_NOT_READY`
   * @throws NotFoundError `DESIGN_FILE_NOT_FOUND` (không đọc được file tầng ở bản trước)
   */
  private async applyMemberDrafts(
    parent: DesignVersion | null,
    drawings: ReadFloorDrawing[],
    floors: readonly Floor[],
    draftIds: readonly string[],
  ): Promise<AppliedDrafts> {
    if (!parent) {
      throw new BadRequestError(
        'INVALID_ROOM_DRAFTS',
        'Chỉ gộp được nháp của chính version đang sửa',
        { invalidDraftIds: [...new Set(draftIds)] },
      );
    }
    const { drafts, draftIds: ids } = await this.rooms.mergeDrafts(
      parent,
      draftIds,
      { selections: [], overrides: [] },
    );
    const result: AppliedDrafts = {
      draftIds: ids,
      addedHandles: [],
      skipped: [],
      stamps: new Map(drafts.map((d) => [d.id, d.updatedAt.getTime()])),
    };
    const changes = drafts.flatMap((d) =>
      d.layoutChanges.map((c) => ({ draftId: d.id, c })),
    );
    let parentAssets: Awaited<
      ReturnType<DesignVersionsRepository['findDrawings']>
    > | null = null;
    for (const floorId of new Set(changes.map((x) => x.c.floorId))) {
      const onFloor = changes.filter((x) => x.c.floorId === floorId);
      let target = drawings.find(
        (d) => 'floor' in d.target && d.target.floor.id === floorId,
      );
      if (!target) {
        parentAssets ??= await this.versions.findDrawings(parent.id);
        const asset = parentAssets.find((a) => a.floorId === floorId);
        const data = asset ? await this.storage.read(asset.fileKey) : null;
        const floor = floors.find((f) => f.id === floorId);
        const scene = DesignVersion.sceneOf(parent.sceneJson, floorId);
        const drawing = data
          ? this.cad.readDxf(data, {
              wallHeight: scene?.wallHeight ?? DEFAULT_WALL_HEIGHT,
            })
          : null;
        if (!asset || !data || !floor || !drawing) {
          throw this.parentFileNotFound(parent.id, floorId);
        }
        target = {
          target: { floor },
          file: {
            buffer: data,
            size: data.length,
            originalname: asset.fileName,
            mimetype: DXF_CONTENT_TYPE,
          },
          data,
          drawing,
        };
        drawings.push(target);
      }
      const applied = this.cad.applyLayoutChanges(
        target.data,
        onFloor.map((x) => x.c),
      );
      const merged = applied
        ? this.cad.readDxf(applied.data, {
            wallHeight: target.drawing.scene.wallHeight,
          })
        : null;
      if (!applied || !merged)
        throw this.parentFileNotFound(parent.id, floorId);
      for (const a of applied.addedHandles) {
        result.addedHandles.push({
          draftId: onFloor[a.index].draftId,
          fromHandle: onFloor[a.index].c.handle,
          handle: a.handle,
        });
      }
      for (const s of applied.skipped) {
        const { draftId, c } = onFloor[s.index];
        result.skipped.push({
          draftId,
          op: c.op,
          handle: c.handle,
          blockName: c.blockName,
          reason: s.reason,
        });
      }
      target.data = applied.data;
      target.drawing = merged;
    }
    return result;
  }

  private parentFileNotFound(
    versionId: string,
    floorId: string,
  ): NotFoundError {
    return new NotFoundError(
      'DESIGN_FILE_NOT_FOUND',
      'Không đọc được file bản vẽ của tầng nên không gộp được nháp',
      { designVersionId: versionId, floorId },
    );
  }

  /**
   * Quy tắc 5: bản LAYOUT_2D đầu tiên chỉ tạo khi khách đã chọn concept; concept đó làm `parent_version_id`.
   * @throws BusinessRuleError `CONCEPT_NOT_APPROVED`
   */
  private async approvedConceptOf(projectId: string): Promise<DesignVersion> {
    const concepts = await this.versions.findByStage(projectId, 'CONCEPT');
    const approved = concepts.find((c) => c.status === 'APPROVED');
    if (!approved) {
      throw new BusinessRuleError(
        'CONCEPT_NOT_APPROVED',
        'Khách hàng chưa chọn concept: chưa tạo được bản mặt bằng đầu tiên',
        { projectId },
      );
    }
    return approved;
  }

  /**
   * Ghép file với tầng đích. Có `floors`: chỉ nhận field `files`, cùng số phần tử, mỗi phần tử là tầng có sẵn
   * (`floorId`) hoặc tầng mới (`level` + `name`). Tầng mới trùng level với một tầng có sẵn của căn: tầng đó chưa có
   * bản vẽ ở bản trước (`drawnFloorIds`, vd tầng 2 tạo từ khảo sát) → dùng luôn tầng có sẵn; đã có bản vẽ →
   * `FLOOR_LEVEL_EXISTS`. Không có `floors` (kiểu cũ): đúng 1 file → tầng thấp nhất (căn chưa có tầng nào thì tạo Tầng 1).
   * @throws RequestValidationError `floors` không khớp số file, thiếu file
   * @throws BusinessRuleError `FLOOR_NOT_IN_APARTMENT` | `DUPLICATE_FLOOR`
   * @throws ConflictError `FLOOR_LEVEL_EXISTS`
   */
  private pairFilesWithFloors(
    targets: FloorTarget[] | undefined,
    received: UploadedDxfFiles,
    floors: readonly Floor[],
    drawnFloorIds: ReadonlySet<string>,
  ): {
    target: FloorDrawing['target'];
    file: UploadedFileData;
    field: string;
  }[] {
    const all = [...received.files, ...(received.file ? [received.file] : [])];
    if (!all.length) {
      throw new RequestValidationError([
        { field: 'files', errors: ['Cần ít nhất một file DXF (field files)'] },
      ]);
    }
    if (targets === undefined) {
      if (all.length !== 1) throw this.floorsMismatch(all.length, 0);
      const lowest = Floor.lowest(floors);
      return [
        {
          target: lowest
            ? { floor: lowest }
            : {
                newFloor: {
                  level: 1,
                  name: 'Tầng 1',
                  floorHeightMm: DEFAULT_FLOOR_HEIGHT_MM,
                },
              },
          file: all[0],
          field: received.file ? 'file' : 'files',
        },
      ];
    }
    if (received.file || targets.length !== received.files.length) {
      throw this.floorsMismatch(all.length, targets.length);
    }
    const seenFloors = new Set<string>();
    const seenLevels = new Set<number>();
    return targets.map((t, i) => {
      const field = `floors[${i}]`;
      if (t.floorId !== undefined) {
        if (
          t.level !== undefined ||
          t.name !== undefined ||
          t.floorHeightMm !== undefined
        ) {
          throw new RequestValidationError([
            {
              field,
              errors: [
                'Tầng có sẵn chỉ gửi floorId; tầng mới gửi level + name (+ floorHeightMm)',
              ],
            },
          ]);
        }
        const floor = floors.find((f) => f.id === t.floorId);
        if (!floor) {
          throw new BusinessRuleError(
            'FLOOR_NOT_IN_APARTMENT',
            'Tầng không thuộc căn nhà của dự án',
            { floorId: t.floorId },
          );
        }
        if (seenFloors.has(floor.id) || seenLevels.has(floor.level)) {
          throw this.duplicateFloor(floor.level);
        }
        seenFloors.add(floor.id);
        seenLevels.add(floor.level);
        return { target: { floor }, file: received.files[i], field: 'files' };
      }
      if (t.level === undefined || t.name === undefined) {
        throw new RequestValidationError([
          {
            field,
            errors: [
              'Mỗi tầng cần floorId (tầng có sẵn) hoặc level + name (tầng mới)',
            ],
          },
        ]);
      }
      // Căn đã có tầng cùng level (vd tầng 2 từ khảo sát) mà bản trước chưa vẽ: dùng luôn tầng đó thay vì tạo mới.
      const existing = floors.find((f) => f.level === t.level);
      if (existing) {
        if (drawnFloorIds.has(existing.id)) {
          throw new ConflictError(
            'FLOOR_LEVEL_EXISTS',
            'Căn đã có tầng này, chọn tầng có sẵn thay vì tạo mới',
            { apartmentId: existing.apartmentId, level: t.level },
          );
        }
        if (seenFloors.has(existing.id) || seenLevels.has(existing.level)) {
          throw this.duplicateFloor(existing.level);
        }
        seenFloors.add(existing.id);
        seenLevels.add(existing.level);
        return {
          target: { floor: existing },
          file: received.files[i],
          field: 'files',
        };
      }
      if (seenLevels.has(t.level)) throw this.duplicateFloor(t.level);
      seenLevels.add(t.level);
      return {
        target: {
          newFloor: {
            level: t.level,
            name: t.name,
            floorHeightMm: t.floorHeightMm ?? DEFAULT_FLOOR_HEIGHT_MM,
          },
        },
        file: received.files[i],
        field: 'files',
      };
    });
  }

  /**
   * Phần chạy trong transaction của `uploadLayout`: trả id version mới và hạn duyệt vừa ghi cho đợt của giai đoạn
   * (quy tắc 8; không có đợt / đợt đã phát hành → không ghi). `basedOn`: bản trước lúc kiểm (trước khi lưu file); bản
   * trước đã đổi → kiểm lại tường / cửa, hoặc 409 nếu file đã được trả phòng Member về theo bản cũ / đã gộp nháp.
   * `basedOn.drafts` (nháp đã áp lên file): kiểm lại như edits (`mergeDrafts` + nháp không đổi từ lúc áp), comment
   * Member đánh dấu trong nháp → ADDRESSED, nháp bị xóa trước khi chuyển nháp còn lại sang version mới. `sourceKeys`:
   * file DXF Member của nháp đã gộp, dọn sau commit.
   */
  private async createUploadVersion(
    project: Project,
    actor: AuthUser,
    input: UploadLayoutInput,
    drawings: readonly FloorDrawing[],
    floors: readonly Floor[],
    basedOn: {
      parentId: string | null;
      memberRoomsKept: boolean;
      drafts: AppliedDrafts | null;
    },
  ): Promise<{
    id: string;
    review: StageReview | null;
    sourceKeys: string[];
  }> {
    const versionType = LAYOUT;
    const stage = await this.versions.findByStageForUpdate(
      project.id,
      versionType,
    );
    const revisionType = this.designs.revisionTypeFor(
      stage,
      input.revisionType,
    );
    await this.designs.assertCanAddRevision(project.id, stage, revisionType);
    const parent = stage.at(-1) ?? null;
    if ((parent?.id ?? null) !== basedOn.parentId) {
      if (basedOn.memberRoomsKept || basedOn.drafts) {
        throw this.versionConflict();
      }
      // Kiểm lại tường / cửa với bản trước đã khóa (khác bản đã kiểm trước khi lưu file).
      this.assertStructureUnchanged(
        parent,
        drawings,
        await this.baseDrawingsOf(parent, drawings),
      );
    }
    const apartmentId = project.requireApartmentId();
    const created = await this.apartments.createFloors(
      apartmentId,
      drawings
        .flatMap((d) => ('newFloor' in d.target ? [d.target.newFloor] : []))
        .map((f) => ({
          level: f.level as number,
          name: f.name as string,
          floorHeightMm: f.floorHeightMm ?? DEFAULT_FLOOR_HEIGHT_MM,
        })),
    );
    const floorOf = (d: FloorDrawing): Floor =>
      'floor' in d.target
        ? d.target.floor
        : (created.find(
            (f) =>
              'newFloor' in d.target && f.level === d.target.newFloor.level,
          ) as Floor);
    const levelOf = new Map(
      [...floors, ...created].map((f) => [f.id, f.level]),
    );

    await this.comments.assertOpenRootsVisibleAt(
      input.addressedCommentIds,
      parent,
    );
    // Nháp đã áp lên file: kiểm lại trên bản đã khóa (parent khác lúc áp đã 409 ở trên).
    let merged: Awaited<ReturnType<DesignRoomsService['mergeDrafts']>> | null =
      null;
    if (basedOn.drafts && parent) {
      merged = await this.rooms.mergeDrafts(parent, basedOn.drafts.draftIds, {
        selections: [],
        overrides: [],
      });
      this.rooms.assertDraftsUnchanged(basedOn.drafts.stamps, merged.drafts);
    }
    // Bản LAYOUT_2D đầu tiên: cha là concept khách đã chọn (chỉ ghi `parent_version_id`, không chép gì từ concept).
    const concept = !parent ? await this.approvedConceptOf(project.id) : null;
    const uploaded = new Set(drawings.map((d) => floorOf(d).id));
    const plan = DesignVersion.planFloors(
      parent
        ? {
            sceneJson: parent.sceneJson,
            elements: await this.versions.findElements(parent.id),
          }
        : null,
      uploaded,
    );
    const previous = DesignElement.indexByKey(plan.replacedElements);
    const now = this.clock.now();
    if (parent) {
      parent.supersede();
      await this.versions.saveStatuses([parent]);
    }
    const review = await this.contracts.tryStartStageReview(
      project.id,
      stageMilestoneOf(versionType),
      now,
    );

    const newScenes: FloorScene[] = [];
    const newElements: NewVersionElement[] = [];
    for (const d of drawings) {
      const floorId = floorOf(d).id;
      const attached = await this.rooms.attachRooms(
        apartmentId,
        floorId,
        d.drawing,
        DesignVersion.sceneOf(parent?.sceneJson ?? null, floorId)?.rooms ?? [],
      );
      newScenes.push({
        floorId,
        scene: {
          ...d.drawing.scene,
          rooms: attached.rooms,
          warnings: [
            ...d.drawing.scene.warnings,
            ...d.categoryWarnings,
            ...attached.warnings,
          ],
        },
      });
      newElements.push(
        ...this.toElements(
          d.drawing.blocks,
          floorId,
          d.categories,
          previous,
          false, // LAYOUT_2D chưa có sản phẩm đã chọn
          attached.roomIds,
        ),
      );
    }
    const keptFloorIds = new Set(plan.keptFloors.map((f) => f.floorId));
    const elements: NewVersionElement[] = [
      ...plan.keptElements.map((e) => copyElement(e)),
      ...newElements,
    ];
    const assets: NewVersionAsset[] = [
      ...(parent
        ? await this.designs.drawingCopies(parent.id, keptFloorIds)
        : []),
      ...drawings.map((d) => ({
        projectId: project.id,
        floorId: floorOf(d).id,
        assetType: 'DRAWING_2D' as const,
        fileKey: d.key,
        fileName: d.file.originalname.slice(0, 255) || 'layout.dxf',
        mimeType: DXF_CONTENT_TYPE,
        sizeBytes: String(d.data.length),
        uploadedById: actor.id,
      })),
    ];

    const version = Object.assign(new DesignVersion(), {
      projectId: project.id,
      milestoneId: review?.milestone.id ?? null,
      parentVersionId: parent?.id ?? concept?.id ?? null,
      versionType,
      versionNo: (parent?.versionNo ?? 0) + 1,
      revisionType,
      sourceType: 'UPLOAD',
      sceneJson: {
        floors: [...plan.keptFloors, ...newScenes].sort(
          (a, b) =>
            (levelOf.get(a.floorId) ?? 0) - (levelOf.get(b.floorId) ?? 0),
        ),
      },
      title: input.title,
      description: input.description,
      status: 'SUBMITTED',
      sourceGenerationId: null,
      createdById: actor.id,
      submittedAt: now,
      approvedAt: null,
    } satisfies Partial<DesignVersion>);
    const saved = await this.versions.createWithContent(
      version,
      elements,
      assets,
    );
    if (!saved) throw this.versionConflict();
    if (parent) {
      await this.designs.resolvePendingRevisions(parent.id, saved.id, now);
    }
    // Comment Member đánh dấu đã xử lý trong nháp được gộp: chỉ comment gốc còn OPEN hiện ở bản trước (như edits).
    const addressedFromDrafts =
      merged && parent
        ? await this.comments.openRootIdsVisibleAt(
            merged.addressedCommentIds,
            parent,
          )
        : [];
    await this.comments.markAddressedIn(
      [...new Set([...input.addressedCommentIds, ...addressedFromDrafts])],
      saved,
    );
    // Nháp đã gộp xóa trước, để không bị chuyển sang version mới.
    if (merged) await this.rooms.removeDrafts(merged.draftIds);
    if (parent) await this.rooms.carryForward(parent.id, saved);
    return {
      id: saved.id,
      review,
      sourceKeys: merged?.drafts.flatMap((d) => d.sourceFileKey ?? []) ?? [],
    };
  }

  /**
   * Danh mục của món theo tên block: trùng `products.block_code` → danh mục của sản phẩm; không thì
   * `product_categories.code` trùng tên (gạch ngang → gạch dưới); không thì bỏ đuôi `-xxx` (`BED-01` → `BED`).
   * Không thấy → `null` + cảnh báo.
   */
  async resolveCategories(blocks: readonly CadBlock[]): Promise<{
    byBlockName: Map<string, string | null>;
    warnings: string[];
  }> {
    const names = [...new Set(blocks.map((b) => b.blockName))];
    const byProduct = await this.products.findCategoryIdsByBlockCodes(names);
    const candidates = (name: string) => {
      const prefix = name.includes('-')
        ? name.slice(0, name.lastIndexOf('-'))
        : null;
      return [name, prefix]
        .filter((c): c is string => !!c)
        .map((c) => c.toUpperCase().replace(/[\s-]+/g, '_'));
    };
    const byCode = await this.catalog.findActiveCategoryIdsByCodes([
      ...new Set(names.flatMap(candidates)),
    ]);
    const byBlockName = new Map<string, string | null>();
    const warnings: string[] = [];
    for (const name of names) {
      const id =
        byProduct.get(name) ??
        candidates(name)
          .map((c) => byCode.get(c))
          .find((c) => c !== undefined) ??
        null;
      byBlockName.set(name, id);
      if (id === null) {
        warnings.push(`Block ${name} chưa gán được danh mục sản phẩm.`);
      }
    }
    return { byBlockName, warnings };
  }

  /**
   * Block DXF của một tầng → món; `overrides` chép từ món cùng khóa `(floor_id, dxf_handle)` ở bản cha (quy tắc 6).
   * `keepSelections` (RENDER_3D): món khớp khóa giữ sản phẩm đã chọn (giá snapshot cũ) nếu sản phẩm vẫn cùng danh mục
   * với món mới (đổi block sang danh mục khác → Not chosen); món mới → Not chosen.
   */
  toElements(
    blocks: readonly CadBlock[],
    floorId: string,
    categoryOf: Map<string, string | null>,
    previous: Map<string, DesignElement>,
    keepSelections: boolean,
    roomIds: readonly (string | null)[],
  ): NewVersionElement[] {
    const seen = new Set<string>();
    return blocks.map((b) => {
      // handle trùng trong file / quá dài không nhận lại được → bỏ handle (UQ theo version + tầng)
      const handle =
        b.handle &&
        b.handle.length <= DXF_HANDLE_MAX_LENGTH &&
        !seen.has(b.handle)
          ? b.handle
          : null;
      if (handle) seen.add(handle);
      const key = DesignElement.keyOf({ floorId, dxfHandle: handle });
      const prev = key ? previous.get(key) : undefined;
      const categoryId = categoryOf.get(b.blockName) ?? null;
      const keep =
        keepSelections &&
        !!prev?.selection &&
        categoryId !== null &&
        prev.selection.product?.categoryId === categoryId;
      const positive = (mm: number) => (mm > 0 ? mm : null);
      return {
        floorId,
        roomId: b.roomIndex === null ? null : roomIds[b.roomIndex],
        categoryId,
        name: b.blockName.slice(0, 150),
        elementType: ELEMENT_TYPE_BY_LAYER[b.layerKind],
        position: {
          x: Math.round(b.x * 1000) / 1000,
          y: Math.round(b.y * 1000) / 1000,
          rotation_deg: b.rotationDeg,
        },
        widthMm: positive(b.widthMm),
        depthMm: positive(b.depthMm),
        heightMm: null,
        colorCode: null,
        note: null,
        dxfHandle: handle,
        blockName: b.blockName.slice(0, 100),
        overrides: prev?.overrides || null,
        selection: keep && prev ? selectionData(prev) : null,
      };
    });
  }

  private floorsMismatch(
    files: number,
    floors: number,
  ): RequestValidationError {
    return new RequestValidationError([
      {
        field: 'floors',
        errors: [
          floors === 0
            ? 'Upload nhiều file phải gửi floors (JSON, cùng thứ tự với files)'
            : `Số tầng (${floors}) phải bằng số file ở field files (${files}); không gửi kèm field file`,
        ],
      },
    ]);
  }

  private versionConflict(): ConflictError {
    return new ConflictError(
      'DESIGN_VERSION_CONFLICT',
      'Có version khác vừa được tạo cùng lúc, vui lòng thử lại',
    );
  }

  private duplicateFloor(level: number): BusinessRuleError {
    return new BusinessRuleError(
      'DUPLICATE_FLOOR',
      'Mỗi tầng chỉ upload một file trong một lần',
      { level },
    );
  }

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
