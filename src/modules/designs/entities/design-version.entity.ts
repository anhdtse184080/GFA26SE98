import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import type {
  CadOpening,
  CadRailing,
  CadScene,
  CadWall,
  PlanPoint,
} from '../../../common/ports/cad-files.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { PaymentMilestone } from '../../contracts/entities/payment-milestone.entity.js';
import { Project } from '../../projects/entities/project.entity.js';
import { User } from '../../users/entities/user.entity.js';

export const DESIGN_VERSION_TYPES = [
  'CONCEPT',
  'LAYOUT_2D',
  'RENDER_3D',
] as const;
export type DesignVersionType = (typeof DESIGN_VERSION_TYPES)[number];

/** Designer chọn khi tạo version sửa; bản đầu tiên của mỗi `version_type` và version `CONCEPT` để `null`. */
export const REVISION_TYPES = ['MINOR', 'MAJOR'] as const;
export type RevisionType = (typeof REVISION_TYPES)[number];

/** `UPLOAD` = upload file DXF; `EDIT` = đổi mẫu / chỉnh `overrides` trên web, dùng lại DXF của version cha. */
export const DESIGN_SOURCE_TYPES = ['UPLOAD', 'EDIT'] as const;
export type DesignSourceType = (typeof DESIGN_SOURCE_TYPES)[number];

export const DESIGN_VERSION_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'REVISION_REQUESTED',
  'APPROVED',
  'SUPERSEDED',
] as const;
export type DesignVersionStatus = (typeof DESIGN_VERSION_STATUSES)[number];

/**
 * Số version `MAJOR` tối đa mỗi giai đoạn khi dự án chưa có hợp đồng (dữ liệu dev). Có hợp đồng thì dùng
 * `contracts.max_revisions_per_stage` (DB_CONTEXT §6 quy tắc 7).
 */
export const DEFAULT_MAX_MAJOR_REVISIONS_PER_STAGE = 3;

/**
 * Khách duyệt bản RENDER_3D (Products), phát trong transaction duyệt bằng `emitAsync`: listener chạy cùng transaction,
 * ném lỗi thì duyệt bị rollback (listener phải khai báo `suppressErrors: false`, và KHÔNG dùng `async: true` vì
 * eventemitter2 khi đó gọi listener qua setImmediate, `emitAsync` không chờ, lỗi bị mất).
 * Event chạy MỖI LẦN khách duyệt bản RENDER_3D, kể cả lần duyệt lại sau khi khách yêu cầu đổi báo giá
 * (module quotations tạo báo giá `revision_no + 1`). Listener khác (vd sau này phát hành đợt RENDER_3D)
 * phải chống làm lặp: đợt đã INVOICED / PAID thì bỏ qua.
 */
export const RENDER_APPROVED_EVENT = 'design.render-approved';

export interface RenderApprovedEvent {
  versionId: string;
  projectId: string;
  /** Người duyệt (customer). */
  actorId: string;
}

/**
 * Chuyển trạng thái hợp lệ. `SUPERSEDED → APPROVED`: khách chọn duyệt một bản cũ (quy tắc 7).
 * `APPROVED → REVISION_REQUESTED`: chỉ bản RENDER_3D, khi khách yêu cầu đổi báo giá (mở lại giai đoạn Products).
 * `APPROVED → SUPERSEDED`: khách mở lại một bản LAYOUT_2D (bước chọn sản phẩm quay về mặt bằng): bản 2D đã duyệt bị
 * thay bằng bản 2D mới chép từ bản khách chọn.
 */
const DESIGN_VERSION_STATUS_TRANSITIONS: Readonly<
  Record<DesignVersionStatus, readonly DesignVersionStatus[]>
> = {
  DRAFT: ['SUBMITTED'],
  SUBMITTED: ['REVISION_REQUESTED', 'APPROVED', 'SUPERSEDED'],
  REVISION_REQUESTED: ['APPROVED', 'SUPERSEDED'],
  SUPERSEDED: ['APPROVED'],
  APPROVED: ['REVISION_REQUESTED', 'SUPERSEDED'],
};

/** Phần bản vẽ của một tầng (tường, cửa, phòng tự nhận…, đọc từ file DXF của tầng đó). */
export interface FloorScene {
  floorId: string;
  scene: CadScene;
}

/**
 * `design_versions.scene_json` (DB_CONTEXT v8): một phần tử cho mỗi tầng có bản vẽ, xếp theo `level`.
 * Khóa JSONB viết camelCase (DB_CONTEXT §5).
 */
export interface SceneJson {
  floors: FloorScene[];
}

/** Phần tầng giữ nguyên khi upload (chép từ version cha) và phần bị thay bằng file mới. */
export interface FloorPlan<E> {
  /** Scene các tầng không upload, chép từ version cha. */
  keptFloors: FloorScene[];
  /** Món ở các tầng không upload: chép nguyên sang version mới. */
  keptElements: E[];
  /** Món của version cha ở các tầng upload: chỉ để nhận lại `overrides` theo khóa `(floor_id, dxf_handle)`. */
  replacedElements: E[];
}

export interface FloorSceneChange {
  floorId: string;
  wallsChanged: boolean;
  openingsChanged: boolean;
}

/**
 * Sai số khi so tường / cửa giữa hai bản vẽ (mét): AutoCAD lưu lại file có thể lệch vài số lẻ, không được coi là sửa
 * tường / cửa. Góc cửa dùng `STRUCTURE_TOLERANCE_RAD`.
 */
export const STRUCTURE_TOLERANCE_M = 0.001;
export const STRUCTURE_TOLERANCE_RAD = 0.001;

/** Tường / cửa khác nhau giữa hai bản vẽ của một tầng (`DesignVersion.structureChanges`). */
export interface StructureChanges {
  wallsChanged: boolean;
  /** Cửa / cửa sổ bị thêm, xóa, dời, đổi block / bề rộng / góc (lấy bản trong file mới nếu còn). */
  changedOpenings: Pick<CadOpening, 'handle' | 'blockName'>[];
}

/** Đủ để tính nhãn / đếm Major (version cùng `version_type`). */
export type VersionRevisionInfo = Pick<
  DesignVersion,
  'id' | 'versionNo' | 'revisionType'
>;

/**
 * Mỗi lần designer nộp bản vẽ, mỗi concept AI, mỗi lần lưu chỉnh sửa trên web. Không xóa.
 * `version_no` tăng theo `(project_id, version_type)`; nhãn v1, v1.1… tính lúc hiển thị.
 * File DXF nằm ở `design_assets` (`DRAWING_2D`). `source_generation_id` FK→`ai_generations` (migration 024).
 */
@Entity({ name: 'design_versions' })
@Unique('uq_design_versions_project_id_version_type_version_no', [
  'projectId',
  'versionType',
  'versionNo',
])
@Check(
  'chk_design_versions_version_type',
  sqlIn('version_type', DESIGN_VERSION_TYPES),
)
@Check(
  'chk_design_versions_revision_type',
  sqlIn('revision_type', REVISION_TYPES),
)
@Check(
  'chk_design_versions_source_type',
  sqlIn('source_type', DESIGN_SOURCE_TYPES),
)
@Check('chk_design_versions_status', sqlIn('status', DESIGN_VERSION_STATUSES))
@Check('chk_design_versions_version_no', '"version_no" > 0')
@Check('chk_design_versions_parent_version_id', '"parent_version_id" <> "id"')
export class DesignVersion {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_design_versions',
  })
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { nullable: false })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_design_versions_project_id',
  })
  project?: Relation<Project>;

  /** Đợt thanh toán của giai đoạn; phải cùng dự án (qua `contracts.project_id`). */
  @Column({ name: 'milestone_id', type: 'uuid', nullable: true })
  milestoneId: string | null;

  @ManyToOne(() => PaymentMilestone, { nullable: true })
  @JoinColumn({
    name: 'milestone_id',
    foreignKeyConstraintName: 'fk_design_versions_milestone_id',
  })
  milestone?: Relation<PaymentMilestone> | null;

  @Column({ name: 'parent_version_id', type: 'uuid', nullable: true })
  parentVersionId: string | null;

  @ManyToOne(() => DesignVersion, { nullable: true })
  @JoinColumn({
    name: 'parent_version_id',
    foreignKeyConstraintName: 'fk_design_versions_parent_version_id',
  })
  parentVersion?: Relation<DesignVersion> | null;

  @Column({ name: 'version_type', type: 'varchar', length: 20 })
  versionType: DesignVersionType;

  @Column({ name: 'version_no', type: 'integer' })
  versionNo: number;

  @Column({
    name: 'revision_type',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  revisionType: RevisionType | null;

  @Column({ name: 'source_type', type: 'varchar', length: 10 })
  sourceType: DesignSourceType;

  /** Theo từng tầng: tường, cửa (kèm tường chứa cửa), phòng tự nhận, `unitScale`, `wallHeight`, cảnh báo khi đọc DXF. Chỉ đọc sau khi tạo. */
  @Column({ name: 'scene_json', type: 'jsonb', nullable: true })
  sceneJson: SceneJson | null;

  @Column({ name: 'title', type: 'varchar', length: 255 })
  title: string;

  @Column({ name: 'description', type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'status', type: 'varchar', length: 30 })
  status: DesignVersionStatus;

  /** Lượt gọi AI sinh ra version (`ai_generations`, FK thêm ở migration 024; không khai báo quan hệ). */
  @Column({ name: 'source_generation_id', type: 'uuid', nullable: true })
  sourceGenerationId: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdById: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'created_by',
    foreignKeyConstraintName: 'fk_design_versions_created_by',
  })
  createdBy?: Relation<User>;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt: Date | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  /**
   * Nhãn hiển thị theo từng `version_type` (DB_CONTEXT §4.5): số chính = 1 + số bản `MAJOR` tính đến bản đó,
   * số sau dấu chấm = số bản `MINOR` kể từ bản `MAJOR` gần nhất. `versions` cùng một `version_type`.
   */
  static labelsOf(
    versions: readonly VersionRevisionInfo[],
  ): Map<string, string> {
    const labels = new Map<string, string>();
    let major = 0;
    let minor = 0;
    [...versions]
      .sort((a, b) => a.versionNo - b.versionNo)
      .forEach((v, i) => {
        if (i === 0 || v.revisionType === 'MAJOR') {
          major += 1;
          minor = 0;
        } else {
          minor += 1;
        }
        labels.set(v.id, minor ? `v${major}.${minor}` : `v${major}`);
      });
    return labels;
  }

  /**
   * Upload theo tầng: tầng có trong `uploadedFloorIds` lấy file mới; tầng khác giữ scene + món của version cha.
   * Không có version cha (bản đầu) → chỉ có các tầng upload.
   */
  static planFloors<E extends { floorId: string }>(
    parent: { sceneJson: SceneJson | null; elements: readonly E[] } | null,
    uploadedFloorIds: ReadonlySet<string>,
  ): FloorPlan<E> {
    const floors = parent?.sceneJson?.floors ?? [];
    const elements = parent?.elements ?? [];
    return {
      keptFloors: floors.filter((f) => !uploadedFloorIds.has(f.floorId)),
      keptElements: elements.filter((e) => !uploadedFloorIds.has(e.floorId)),
      replacedElements: elements.filter((e) => uploadedFloorIds.has(e.floorId)),
    };
  }

  /** Scene của một tầng; version không có tầng đó → `null`. */
  static sceneOf(
    sceneJson: SceneJson | null,
    floorId: string,
  ): CadScene | null {
    return sceneJson?.floors.find((f) => f.floorId === floorId)?.scene ?? null;
  }

  /** Điểm trong vòng kín (chẵn-lẻ). */
  static pointInLoop([x, y]: PlanPoint, loop: readonly PlanPoint[]): boolean {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const [xi, yi] = loop[i];
      const [xj, yj] = loop[j];
      if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  /** `rooms.id` của phòng chứa điểm trên một tầng; ngoài mọi phòng, hoặc version cũ chưa có `boundary` → `null`. */
  static roomIdAt(
    sceneJson: SceneJson | null,
    floorId: string,
    point: PlanPoint,
  ): string | null {
    const room = DesignVersion.sceneOf(sceneJson, floorId)?.rooms.find(
      (r) => r.boundary?.length && DesignVersion.pointInLoop(point, r.boundary),
    );
    return room?.roomId ?? null;
  }

  /**
   * Phòng chứa điểm (theo `boundary`); điểm nằm trong tường (đồ treo tường) thì lấy phòng có viền gần nhất trong
   * khoảng `tolerance` (mét). Hai phòng cách gần bằng nhau (chênh < `ambiguity`, vd đồ trên tường chung) → không chọn.
   * `roomId` = `null` khi ngoài mọi phòng / mơ hồ / vùng chưa đặt tên.
   */
  static roomNear(
    sceneJson: SceneJson | null,
    floorId: string,
    point: PlanPoint,
    tolerance: number,
    ambiguity = 0.05,
  ): { roomId: string | null; name: string | null } {
    const rooms = (
      DesignVersion.sceneOf(sceneJson, floorId)?.rooms ?? []
    ).filter((r) => r.boundary?.length);
    const inside = rooms.find((r) =>
      DesignVersion.pointInLoop(point, r.boundary as PlanPoint[]),
    );
    if (inside) return { roomId: inside.roomId ?? null, name: inside.name };
    const [x, y] = point;
    const distance = (loop: readonly PlanPoint[]) =>
      Math.min(
        ...loop.map(([x1, y1], i) => {
          const [x2, y2] = loop[(i + 1) % loop.length];
          const dx = x2 - x1;
          const dy = y2 - y1;
          const len2 = dx * dx + dy * dy;
          const u = len2
            ? Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / len2))
            : 0;
          return Math.hypot(x - x1 - u * dx, y - y1 - u * dy);
        }),
      );
    const near = rooms
      .map((r) => ({ r, d: distance(r.boundary as PlanPoint[]) }))
      .filter((c) => c.d <= tolerance)
      .sort((a, b) => a.d - b.d);
    if (!near.length || (near[1] && near[1].d - near[0].d < ambiguity)) {
      return { roomId: null, name: null };
    }
    return { roomId: near[0].r.roomId ?? null, name: near[0].r.name };
  }

  /**
   * So tường (viền + đường tim, làm tròn mm) và cửa / cửa sổ (handle, block, vị trí, bề rộng) giữa 2 `scene_json`,
   * theo từng tầng (tầng chỉ có ở một bên = đổi). Cờ ở ngoài = có tầng nào đổi.
   */
  static compareScenes(
    from: SceneJson | null,
    to: SceneJson | null,
  ): {
    wallsChanged: boolean;
    openingsChanged: boolean;
    sceneChanges: FloorSceneChange[];
  } {
    const mm = (v: unknown): unknown =>
      Array.isArray(v)
        ? v.map(mm)
        : typeof v === 'number'
          ? Math.round(v * 1000)
          : v && typeof v === 'object'
            ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mm(x)]))
            : v;
    const walls = (s: CadScene | null) =>
      s ? JSON.stringify(mm([s.walls, s.wallSegments])) : null;
    const openings = (s: CadScene | null) =>
      s
        ? JSON.stringify(
            mm(
              s.openings
                .map((o) => [o.handle, o.blockName, o.x, o.y, o.width])
                .sort((p, q) => String(p[0]).localeCompare(String(q[0]))),
            ),
          )
        : null;
    const floorIds = [
      ...new Set([
        ...(from?.floors ?? []).map((f) => f.floorId),
        ...(to?.floors ?? []).map((f) => f.floorId),
      ]),
    ];
    const sceneChanges = floorIds.map((floorId): FloorSceneChange => {
      const a = DesignVersion.sceneOf(from, floorId);
      const b = DesignVersion.sceneOf(to, floorId);
      return {
        floorId,
        wallsChanged: walls(a) !== walls(b),
        openingsChanged: openings(a) !== openings(b),
      };
    });
    return {
      wallsChanged: sceneChanges.some((c) => c.wallsChanged),
      openingsChanged: sceneChanges.some((c) => c.openingsChanged),
      sceneChanges,
    };
  }

  /**
   * Tường / cửa của một tầng có khác giữa `base` (file gốc) và `uploaded` không, với sai số `STRUCTURE_TOLERANCE_M`
   * (khác `compareScenes` chỉ làm tròn mm: hai giá trị nằm hai bên ngưỡng làm tròn sẽ bị coi là khác).
   * Tường: cùng số lượng, mỗi tường (viền ngoài + lỗ, vòng kín có thể bắt đầu ở điểm khác / đi ngược chiều) và mỗi đường
   * tim (hai đầu có thể đảo) khớp một tường của bên kia; lan can (`railings`, bản cũ không có = rỗng) tính vào tường.
   * Cửa: ghép theo handle (không có handle thì theo vị trí).
   */
  static structureChanges(
    base: CadScene,
    uploaded: CadScene,
  ): StructureChanges {
    const near = (a: number, b: number) =>
      Math.abs(a - b) <= STRUCTURE_TOLERANCE_M;
    const samePoint = (p: PlanPoint, q: PlanPoint) =>
      near(p[0], q[0]) && near(p[1], q[1]);
    const sameLoop = (a: readonly PlanPoint[], b: readonly PlanPoint[]) => {
      const n = a.length;
      if (n !== b.length) return false;
      if (!n) return true;
      for (const dir of [1, -1]) {
        for (let s = 0; s < n; s++) {
          if (
            a.every((p, i) => samePoint(p, b[(((s + dir * i) % n) + n) % n]))
          ) {
            return true;
          }
        }
      }
      return false;
    };
    const sameWall = (a: CadWall, b: CadWall) =>
      sameLoop(a.outer, b.outer) && matchAll(a.holes, b.holes, sameLoop);
    const sameSegment = (
      [p1, p2]: [PlanPoint, PlanPoint],
      [q1, q2]: [PlanPoint, PlanPoint],
    ) =>
      (samePoint(p1, q1) && samePoint(p2, q2)) ||
      (samePoint(p1, q2) && samePoint(p2, q1));
    // Lan can tính như tường (đổi lan can = đổi cấu trúc); kín so như vòng, hở so xuôi / ngược. Sàn, cầu thang không so.
    const sameRailing = (a: CadRailing, b: CadRailing) =>
      a.closed === b.closed &&
      (a.closed
        ? sameLoop(a.points, b.points)
        : a.points.length === b.points.length &&
          [a.points, [...a.points].reverse()].some((pts) =>
            pts.every((p, i) => samePoint(p, b.points[i])),
          ));
    const wallsChanged =
      !matchAll(base.walls, uploaded.walls, sameWall) ||
      !matchAll(base.wallSegments, uploaded.wallSegments, sameSegment) ||
      !matchAll(base.railings ?? [], uploaded.railings ?? [], sameRailing);

    const angleNear = (a: number, b: number) => {
      const d = Math.abs(a - b) % (2 * Math.PI);
      return Math.min(d, 2 * Math.PI - d) <= STRUCTURE_TOLERANCE_RAD;
    };
    const sameOpening = (o: CadOpening, p: CadOpening) =>
      o.blockName === p.blockName &&
      o.type === p.type &&
      near(o.x, p.x) &&
      near(o.y, p.y) &&
      near(o.width, p.width) &&
      angleNear(o.rotation, p.rotation);
    const changed: Pick<CadOpening, 'handle' | 'blockName'>[] = [];
    const was = new Map(
      base.openings.flatMap((o) => (o.handle ? [[o.handle, o] as const] : [])),
    );
    const now = new Map(
      uploaded.openings.flatMap((o) =>
        o.handle ? [[o.handle, o] as const] : [],
      ),
    );
    for (const handle of new Set([...now.keys(), ...was.keys()])) {
      const a = was.get(handle);
      const b = now.get(handle);
      if (!a || !b || !sameOpening(a, b)) {
        const o = (b ?? a) as CadOpening;
        changed.push({ handle: o.handle, blockName: o.blockName });
      }
    }
    // Cửa không có handle: ghép theo vị trí; còn thừa ở bên nào thì là đổi.
    const unmatched = base.openings.filter((o) => !o.handle);
    for (const o of uploaded.openings.filter((x) => !x.handle)) {
      const i = unmatched.findIndex((p) => sameOpening(p, o));
      if (i >= 0) unmatched.splice(i, 1);
      else changed.push({ handle: null, blockName: o.blockName });
    }
    for (const o of unmatched) {
      changed.push({ handle: null, blockName: o.blockName });
    }
    return { wallsChanged, changedOpenings: changed };
  }

  /** Số bản `MAJOR` đã dùng (quy tắc 7; `MINOR` không tính). `versions` cùng một `version_type`. */
  static countMajor(versions: readonly VersionRevisionInfo[]): number {
    return versions.filter((v) => v.revisionType === 'MAJOR').length;
  }

  /** Đang chờ khách xem (bản mới nhất chưa bị thay, chưa duyệt). */
  isAwaitingReview(): boolean {
    return this.status === 'SUBMITTED' || this.status === 'REVISION_REQUESTED';
  }

  /**
   * Bản RENDER_3D đầu tiên do hệ thống tạo khi khách duyệt Layout (cha là bản LAYOUT_2D, không thuộc `stage`) mà Lead
   * chưa lưu / upload lần nào (vẫn là bản mới nhất, đang chờ khách): khách chưa duyệt / yêu cầu sửa được (comment vẫn
   * viết được); lần lưu / upload đầu của Lead luôn MINOR (bỏ qua giá trị client gửi). Bản LAYOUT_2D tạo khi khách mở
   * lại bản 2D không tính (khách duyệt được ngay, chặn bởi comment lý do còn mở).
   * `stage` = các version cùng `version_type` của dự án, cũ trước.
   */
  static isAwaitingDesigner(
    version: Pick<
      DesignVersion,
      'id' | 'versionType' | 'parentVersionId' | 'status'
    >,
    stage: readonly Pick<DesignVersion, 'id'>[],
  ): boolean {
    const systemCreated =
      version.versionType === 'RENDER_3D' &&
      version.parentVersionId !== null &&
      !stage.some((v) => v.id === version.parentVersionId);
    return (
      systemCreated &&
      stage.at(-1)?.id === version.id &&
      (version.status === 'SUBMITTED' ||
        version.status === 'REVISION_REQUESTED')
    );
  }

  /**
   * Các bản của "vòng" hiện tại để đếm lượt Major (quy tắc 7) và xét "bản đầu của giai đoạn". RENDER_3D: từ bản do hệ
   * thống tạo gần nhất khi khách duyệt Layout (cha không thuộc `stage`) trở đi; khách mở lại bản 2D rồi duyệt lại thì
   * các bản 3D cũ (đã SUPERSEDED) không còn tính. Giai đoạn khác: cả `stage` (lượt Major 2D tính cả các bản trước lần
   * mở lại). `stage` cùng `version_type`, cũ trước.
   */
  static currentRound<
    T extends Pick<DesignVersion, 'id' | 'versionType' | 'parentVersionId'>,
  >(stage: readonly T[]): readonly T[] {
    if (stage[0]?.versionType !== 'RENDER_3D') return stage;
    const ids = new Set(stage.map((v) => v.id));
    for (let i = stage.length - 1; i >= 0; i--) {
      const parent = stage[i].parentVersionId;
      if (parent !== null && !ids.has(parent)) return stage.slice(i);
    }
    return stage;
  }

  /** SUBMITTED → REVISION_REQUESTED; đã ở REVISION_REQUESTED thì giữ nguyên (khách gửi thêm yêu cầu). */
  requestRevision(): void {
    if (this.status === 'REVISION_REQUESTED') return;
    this.transitionTo('REVISION_REQUESTED');
  }

  approve(at: Date): void {
    this.transitionTo('APPROVED');
    this.approvedAt = at;
  }

  /**
   * Lead nộp concept cho khách xem: DRAFT → SUBMITTED. Chỉ concept có trạng thái DRAFT (Layout / Products tạo là SUBMITTED).
   * @throws BusinessRuleError `INVALID_DESIGN_VERSION_STATUS_TRANSITION`
   */
  submit(at: Date): void {
    if (this.versionType !== 'CONCEPT') {
      throw new BusinessRuleError(
        'INVALID_DESIGN_VERSION_STATUS_TRANSITION',
        'Chỉ nộp được concept; bản Layout / Products được nộp ngay khi tạo',
        { versionType: this.versionType },
      );
    }
    this.transitionTo('SUBMITTED');
    this.submittedAt = at;
  }

  /** Khách không thấy bản DRAFT (chỉ concept chưa nộp mới ở DRAFT). */
  isVisibleToCustomer(): boolean {
    return this.status !== 'DRAFT';
  }

  /**
   * APPROVED → REVISION_REQUESTED: khách yêu cầu đổi báo giá, Lead sửa tiếp giai đoạn Products. Chỉ bản RENDER_3D.
   * @throws BusinessRuleError `INVALID_DESIGN_VERSION_STATUS_TRANSITION`
   */
  reopen(): void {
    if (this.versionType !== 'RENDER_3D') {
      throw new BusinessRuleError(
        'INVALID_DESIGN_VERSION_STATUS_TRANSITION',
        'Chỉ mở lại được bản RENDER_3D đã duyệt',
        { versionType: this.versionType },
      );
    }
    this.transitionTo('REVISION_REQUESTED');
    this.approvedAt = null;
  }

  /** Bản mới hơn thay bản này (upload bản sửa, hoặc khách duyệt một bản cũ hơn). */
  supersede(): void {
    if (this.status === 'SUPERSEDED') return;
    this.transitionTo('SUPERSEDED');
  }

  private transitionTo(next: DesignVersionStatus): void {
    if (!DESIGN_VERSION_STATUS_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_DESIGN_VERSION_STATUS_TRANSITION',
        `Không thể chuyển version từ ${this.status} sang ${next}`,
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }
}

/**
 * Hai danh sách khớp nhau từng phần tử (không theo thứ tự): cùng số phần tử, mỗi phần tử của `a` ghép được với một phần
 * tử chưa dùng của `b`. Thử phần tử cùng vị trí trước (file lưu lại thường giữ thứ tự).
 */
function matchAll<T>(
  a: readonly T[],
  b: readonly T[],
  same: (x: T, y: T) => boolean,
): boolean {
  if (a.length !== b.length) return false;
  const used = new Set<number>();
  return a.every((x, i) => {
    if (!used.has(i) && same(x, b[i])) {
      used.add(i);
      return true;
    }
    const j = b.findIndex((y, k) => !used.has(k) && same(x, y));
    if (j < 0) return false;
    used.add(j);
    return true;
  });
}
