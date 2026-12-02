import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  RequestValidationError,
} from '../../common/errors/index.js';
import {
  CAD_FILES,
  type CadBlock,
  type CadDrawing,
  type CadFiles,
  type CadLayerKind,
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

export const MAX_DXF_BYTES = 20 * 1024 * 1024;
/** Số file DXF tối đa trong một lần upload (mỗi tầng một file). */
export const MAX_DXF_FILES = 10;
export const DXF_CONTENT_TYPE = 'application/dxf';
export const DEFAULT_WALL_HEIGHT = 2.7;
const LAYOUT: DesignVersionType = 'LAYOUT_2D';
const RENDER: DesignVersionType = 'RENDER_3D';
const DXF_HANDLE_MAX_LENGTH = 16;

/** Một món đặt trong phòng, để so đồ trong phòng giữa hai bản (`changedMemberRooms`). */
interface PlacedItem {
  roomId: string | null;
  blockName: string;
  x: number;
  y: number;
  rotationDeg: number;
}

/** Layer của block → `design_elements.element_type` (DB_CONTEXT §4.5). */
const ELEMENT_TYPE_BY_LAYER: Readonly<Record<CadLayerKind, DesignElementType>> =
  {
    FURNITURE: 'FURNITURE',
    LIGHTING: 'LIGHTING',
    WALL_ITEM: 'DECOR',
  };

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
}

/** File nhận được: field `files` (nhiều tầng) và/hoặc field `file` (kiểu cũ, một tầng). */
export interface UploadedDxfFiles {
  files: UploadedFileData[];
  file?: UploadedFileData;
}

/** Một file đã đọc, kèm tầng đích (tầng mới thì chưa có id). */
interface FloorDrawing {
  target: { floor: Floor } | { newFloor: Omit<FloorTarget, 'floorId'> };
  file: UploadedFileData;
  drawing: CadDrawing;
  categories: Map<string, string | null>;
  categoryWarnings: string[];
  key: string;
}

/**
 * Core 3 – Designer upload DXF mặt bằng theo tầng (DB_CONTEXT v8, §6 quy tắc 6, 7): mỗi file là một tầng
 * (có sẵn, hoặc tạo mới), một lần upload = một version cho cả nhà: `LAYOUT_2D` khi dự án IN_DESIGN, `RENDER_3D` khi
 * dự án PRODUCT_SELECTION (sửa hình học ở giai đoạn Products). Tầng không upload thì chép scene,
 * món và file từ bản trước. Nhận lại món theo khóa `(floor_id, dxf_handle)`. Tách khỏi `DesignsService` (~600 dòng).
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
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(CAD_FILES) private readonly cad: CadFiles,
  ) {}

  /**
   * Designer của dự án upload DXF → version `LAYOUT_2D` (dự án IN_DESIGN) hoặc `RENDER_3D` (dự án PRODUCT_SELECTION)
   * (`UPLOAD`, SUBMITTED) + món + file `DRAWING_2D` từng tầng. RENDER_3D: món khớp khóa `(floor_id, dxf_handle)` với
   * bản trước giữ sản phẩm đã chọn (cả `unit_price_snapshot`) nếu vẫn cùng danh mục; món mới = Not chosen;
   * bản trước → SUPERSEDED, yêu cầu sửa đang mở của bản trước → RESOLVED, `addressedCommentIds` (comment gốc OPEN
   * đang hiện ở bản trước, kiểm trước khi lưu file và kiểm lại trong transaction) → ADDRESSED,
   * tạo tầng mới (một transaction). File lưu lên storage trước transaction; ghi DB lỗi thì xóa các file vừa lưu.
   * Bản LAYOUT_2D đầu tiên cần concept APPROVED (quy tắc 5), concept đó là `parent_version_id`.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws RequestValidationError thiếu file, file không phải DXF, `floors` không khớp số file
   * @throws BadRequestError `INVALID_ADDRESSED_COMMENTS` (id sai, hoặc gửi kèm bản đầu của giai đoạn)
   * @throws BusinessRuleError `PROJECT_NOT_IN_DESIGN` | `STAGE_ALREADY_APPROVED` | `REVISION_TYPE_REQUIRED`
   *   | `REVISION_TYPE_NOT_ALLOWED` | `REVISION_LIMIT_REACHED` | `FLOOR_NOT_IN_APARTMENT` | `DUPLICATE_FLOOR`
   *   | `CONCEPT_NOT_APPROVED` | `PREVIOUS_MILESTONE_UNPAID` (RENDER_3D khi đợt LAYOUT_2D chưa PAID)
   *   | `MEMBER_ROOMS_CHANGED` (file đổi đồ trong phòng đang giao cho Member)
   * @throws ConflictError `DESIGN_VERSION_CONFLICT` | `FLOOR_LEVEL_EXISTS`
   */
  async uploadLayout(
    projectId: string,
    actor: AuthUser,
    input: UploadLayoutInput,
    received: UploadedDxfFiles,
  ): Promise<VersionDetail> {
    const { project, versionType } = await this.getUploadableProject(
      projectId,
      actor,
    );
    // Bản RENDER_3D gửi khách duyệt ngay: khách phải trả đợt mặt bằng trước (kiểm trước khi lưu file).
    if (versionType === RENDER) {
      await this.contracts.assertStagePaid(project.id, 'LAYOUT_2D');
    }
    const floors = await this.designs.apartmentFloors(project);
    const pairs = this.pairFilesWithFloors(input.floors, received, floors);
    // kiểm tra sớm để không lưu file vô ích; kiểm lại trong transaction (đã khóa các version của giai đoạn)
    const currentStage = await this.versions.findByStage(
      project.id,
      versionType,
    );
    await this.designs.assertCanAddRevision(
      project.id,
      currentStage,
      this.designs.revisionTypeFor(currentStage, input.revisionType),
    );
    if (versionType === LAYOUT && currentStage.length === 0) {
      await this.approvedConceptOf(project.id);
    }
    await this.comments.assertOpenRootsVisibleAt(
      input.addressedCommentIds,
      currentStage.at(-1) ?? null,
    );
    const drawings: FloorDrawing[] = [];
    for (const { target, file, field } of pairs) {
      const drawing = this.cad.readDxf(file.buffer, {
        wallHeight: input.wallHeight ?? DEFAULT_WALL_HEIGHT,
      });
      if (!drawing) throw invalidDxfFile(field);
      const categories = await this.resolveCategories(drawing.blocks);
      drawings.push({
        target,
        file,
        drawing,
        categories: categories.byBlockName,
        categoryWarnings: categories.warnings,
        key: `projects/${project.id}/design-versions/${randomUUID()}.dxf`,
      });
    }

    const saved: string[] = [];
    let created: { id: string; review: StageReview | null };
    try {
      for (const d of drawings) {
        await this.storage.save(d.key, d.file.buffer, DXF_CONTENT_TYPE);
        saved.push(d.key);
      }
      created = await this.uow.run(() =>
        this.createUploadVersion(
          project,
          versionType,
          actor,
          input,
          drawings,
          floors,
        ),
      );
    } catch (error) {
      for (const key of saved) await this.deleteFileQuietly(key);
      throw error;
    }
    await this.contracts.notifyStageReview(
      project,
      created.review,
      input.title,
    );
    return this.designs.getVersion(created.id, actor);
  }

  // ---------- Private ----------

  /**
   * Dự án Designer upload được và giai đoạn của version mới: IN_DESIGN → LAYOUT_2D, PRODUCT_SELECTION → RENDER_3D.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER` @throws BusinessRuleError `PROJECT_NOT_IN_DESIGN`
   */
  private async getUploadableProject(
    projectId: string,
    actor: AuthUser,
  ): Promise<{ project: Project; versionType: DesignVersionType }> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    this.designs.assertProjectDesigner(project, actor);
    if (project.status === 'IN_DESIGN') return { project, versionType: LAYOUT };
    if (project.status === 'PRODUCT_SELECTION') {
      return { project, versionType: RENDER };
    }
    throw new BusinessRuleError(
      'PROJECT_NOT_IN_DESIGN',
      'Dự án không ở giai đoạn thiết kế mặt bằng hoặc chọn sản phẩm',
      { status: project.status },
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
   * (`floorId`) hoặc tầng mới (`level` + `name`). Không có `floors` (kiểu cũ): đúng 1 file → tầng thấp nhất
   * (căn chưa có tầng nào thì tạo Tầng 1).
   * @throws RequestValidationError `floors` không khớp số file, thiếu file
   * @throws BusinessRuleError `FLOOR_NOT_IN_APARTMENT` | `DUPLICATE_FLOOR`
   */
  private pairFilesWithFloors(
    targets: FloorTarget[] | undefined,
    received: UploadedDxfFiles,
    floors: readonly Floor[],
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
   * (quy tắc 8; không có đợt / đợt đã phát hành → không ghi).
   */
  private async createUploadVersion(
    project: Project,
    versionType: DesignVersionType,
    actor: AuthUser,
    input: UploadLayoutInput,
    drawings: readonly FloorDrawing[],
    floors: readonly Floor[],
  ): Promise<{ id: string; review: StageReview | null }> {
    const stage = await this.versions.findByStageForUpdate(
      project.id,
      versionType,
    );
    // Lần upload đầu từ bản RENDER_3D do hệ thống tạo: luôn MINOR (bỏ qua giá trị client gửi).
    const revisionType = this.designs.revisionTypeFor(
      stage,
      input.revisionType,
    );
    await this.designs.assertCanAddRevision(project.id, stage, revisionType);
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

    const parent = stage.at(-1) ?? null;
    await this.comments.assertOpenRootsVisibleAt(
      input.addressedCommentIds,
      parent,
    );
    // Bản LAYOUT_2D đầu tiên: cha là concept khách đã chọn (chỉ ghi `parent_version_id`, không chép gì từ concept).
    const concept =
      !parent && versionType === LAYOUT
        ? await this.approvedConceptOf(project.id)
        : null;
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
          versionType === RENDER,
          attached.roomIds,
        ),
      );
    }
    if (parent) {
      await this.assertMemberRoomsUntouched(
        project,
        plan.replacedElements,
        newElements,
        newScenes,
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
        sizeBytes: String(d.file.size),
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
    if (!saved) {
      throw new ConflictError(
        'DESIGN_VERSION_CONFLICT',
        'Có version khác vừa được tạo cùng lúc, vui lòng thử lại',
      );
    }
    if (parent) {
      await this.designs.resolvePendingRevisions(parent.id, saved.id, now);
    }
    await this.comments.markAddressedIn(input.addressedCommentIds, saved);
    if (parent) await this.rooms.carryForward(parent.id, saved);
    return { id: saved.id, review };
  }

  /**
   * Mỗi phòng một người sửa (như khi Lead sửa trên web): file Lead upload không được đổi đồ trong phòng đang giao cho
   * Member, nếu không thì phần Member làm (nháp chưa gộp) bị file của Lead đè mất. Lead gộp nháp của Member trước, rồi
   * tải file mới về sửa tiếp; hoặc giao phòng lại cho chính mình. Tường, cửa, phòng không giao vẫn sửa bình thường.
   * @throws BusinessRuleError `MEMBER_ROOMS_CHANGED` (`details.rooms`: id và tên phòng)
   */
  private async assertMemberRoomsUntouched(
    project: Project,
    before: readonly DesignElement[],
    after: readonly NewVersionElement[],
    scenes: readonly FloorScene[],
  ): Promise<void> {
    const memberRooms =
      await this.projects.findRoomIdsAssignedToMembers(project);
    if (!memberRooms.size) return;
    const at = (p: { x: number; y: number; rotation_deg: number } | null) => ({
      x: p?.x ?? 0,
      y: p?.y ?? 0,
      rotationDeg: p?.rotation_deg ?? 0,
    });
    const roomIds = this.changedMemberRooms(
      before.map((e) => ({
        roomId: e.roomId,
        blockName: e.blockName,
        ...at(e.position),
      })),
      after.map((e) => ({
        roomId: e.roomId,
        blockName: e.blockName,
        ...at(e.position),
      })),
      memberRooms,
    );
    if (!roomIds.length) return;
    const nameOf = new Map(
      scenes.flatMap((s) =>
        s.scene.rooms.flatMap((r) => (r.roomId ? [[r.roomId, r.name]] : [])),
      ) as [string, string][],
    );
    throw new BusinessRuleError(
      'MEMBER_ROOMS_CHANGED',
      'File upload sửa đồ trong phòng đang giao cho Member: gộp nháp của Member trước, hoặc giao phòng lại cho chính mình',
      {
        rooms: roomIds.map((id) => ({
          roomId: id,
          name: nameOf.get(id) ?? null,
        })),
      },
    );
  }

  /**
   * Phòng (trong `memberRooms`) mà đồ trong đó khác giữa bản cha và file Lead vừa upload: thêm, xóa, dời, xoay hoặc đổi
   * block. So theo nội dung, không theo handle, vì file Lead tự vẽ lại có handle khác hẳn.
   */
  private changedMemberRooms(
    before: readonly PlacedItem[],
    after: readonly PlacedItem[],
    memberRooms: ReadonlySet<string>,
  ): string[] {
    const count = (items: readonly PlacedItem[]) => {
      const byRoom = new Map<string, Map<string, number>>();
      for (const item of items) {
        if (!item.roomId || !memberRooms.has(item.roomId)) continue;
        const sigs = byRoom.get(item.roomId) ?? new Map<string, number>();
        const sig = this.placementSignature(item);
        sigs.set(sig, (sigs.get(sig) ?? 0) + 1);
        byRoom.set(item.roomId, sigs);
      }
      return byRoom;
    };
    const was = count(before);
    const now = count(after);
    const same = (a?: Map<string, number>, b?: Map<string, number>) =>
      (a?.size ?? 0) === (b?.size ?? 0) &&
      [...(a ?? [])].every(([sig, n]) => b?.get(sig) === n);
    return [...new Set([...was.keys(), ...now.keys()])].filter(
      (roomId) => !same(was.get(roomId), now.get(roomId)),
    );
  }

  /** Món như nhau khi cùng block, cùng tâm (làm tròn 1 cm) và cùng góc (làm tròn 0,1°). */
  private placementSignature(item: PlacedItem): string {
    const r = (v: number, step: number) => Math.round(v / step);
    return [
      item.blockName,
      r(item.x, 0.01),
      r(item.y, 0.01),
      r(((item.rotationDeg % 360) + 360) % 360, 0.1),
    ].join('|');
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
