import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { Room } from '../../apartments/entities/room.entity.js';
import { DesignerProfile } from '../../users/entities/designer-profile.entity.js';
import { DesignVersion } from './design-version.entity.js';

export const ROOM_DRAFT_STATUSES = ['DRAFT', 'READY'] as const;
export type RoomDraftStatus = (typeof ROOM_DRAFT_STATUSES)[number];

const ROOM_DRAFT_STATUS_TRANSITIONS: Readonly<
  Record<RoomDraftStatus, readonly RoomDraftStatus[]>
> = {
  DRAFT: ['READY'],
  READY: ['DRAFT'],
};

export const DROPPED_CHANGE_KINDS = [
  'SELECTION',
  'OVERRIDES',
  'LAYOUT',
] as const;
export type DroppedChangeKind = (typeof DROPPED_CHANGE_KINDS)[number];
export const DROPPED_CHANGE_REASONS = [
  'PRODUCT_CHANGED',
  'ELEMENT_REMOVED',
  'ROOM_CHANGED',
  'ELEMENT_CHANGED',
  'BLOCK_NOT_IN_BASE',
] as const;
export type DroppedChangeReason = (typeof DROPPED_CHANGE_REASONS)[number];

export interface DraftSelection {
  elementId: string;
  productId: string;
  /** Sản phẩm của món lúc Member bắt đầu sửa (null = chưa chọn); server ghi, không nhận từ client. */
  baseProductId: string | null;
}

export interface DraftOverride {
  elementId: string;
  overrides: Record<string, unknown>;
  baseProductId: string | null;
}

/** Thay đổi bị bỏ khi chuyển nháp sang version mới; hết tác dụng ở lần lưu nháp kế tiếp. */
export interface DroppedDraftChange {
  kind: DroppedChangeKind;
  /** Id món ở version cũ. */
  elementId: string;
  floorId: string;
  dxfHandle: string | null;
  productId: string | null;
  baseProductId: string | null;
  currentProductId: string | null;
  reason: DroppedChangeReason;
  /** `kind = LAYOUT`: loại thay đổi vị trí bị bỏ. */
  op?: LayoutOp;
}

export const LAYOUT_OPS = ['ADD', 'DELETE', 'MOVE'] as const;
export type LayoutOp = (typeof LAYOUT_OPS)[number];

/**
 * Thay đổi vị trí đồ từ file DXF Member upload (DB_CONTEXT v12). `handle`: handle INSERT trong file (ADD: handle ở
 * file của Member, file tổng cấp handle mới khi gộp). `insert`, `scale`, `rotation` theo đơn vị bản vẽ / độ;
 * `at`: tâm món (mét) để kiểm tra phòng.
 */
export interface DraftLayoutChange {
  op: LayoutOp;
  floorId: string;
  handle: string | null;
  blockName: string;
  layer: string;
  insert: { x: number; y: number };
  rotation: number;
  scale: { x: number; y: number };
  at: { x: number; y: number };
}

export const IGNORED_LAYOUT_REASONS = [
  'OUTSIDE_ASSIGNED_ROOMS',
  'MOVED_OUT_OF_ROOM',
  'BLOCK_NOT_IN_BASE',
  'UNKNOWN_ROOM',
  'STRUCTURE_LEAD_ONLY',
] as const;
export type IgnoredLayoutReason = (typeof IGNORED_LAYOUT_REASONS)[number];

export interface AcceptedLayoutChange {
  op: LayoutOp;
  handle: string | null;
  blockName: string;
  roomId: string;
  roomName: string;
}

export interface IgnoredLayoutChange {
  handle: string | null;
  blockName: string | null;
  roomName: string | null;
  reason: IgnoredLayoutReason;
}

/** Lần upload DXF gần nhất của nháp: thay đổi nhận vào phòng này và mọi phần bị bỏ qua của lần upload đó. */
export interface DraftLastUpload {
  uploadedAt: string;
  fileName: string;
  accepted: AcceptedLayoutChange[];
  ignored: IgnoredLayoutChange[];
}

/** Vị trí món để so khi chuyển nháp sang version mới. */
export interface LayoutElementState {
  id: string;
  roomId: string | null;
  blockName: string;
  position: unknown;
}

/** `room_edit_drafts.changes`, khóa camelCase (DB_CONTEXT §5). */
export interface RoomDraftChanges {
  selections: DraftSelection[];
  overrides: DraftOverride[];
  /** Comment Member cho là đã xử lý: chỉ để Lead tick sẵn khi Merge, không tự ADDRESS. */
  addressedCommentIds: string[];
  droppedChanges: DroppedDraftChange[];
  /** v12: thay đổi vị trí từ DXF Member upload; nháp cũ không có (đọc `?? []`). */
  layoutChanges?: DraftLayoutChange[];
  lastUpload?: DraftLastUpload | null;
}

/** Nháp chỉnh sửa theo phòng của một version RENDER_3D; gộp vào version EDIT rồi xóa. */
@Entity({ name: 'room_edit_drafts' })
@Unique('uq_room_edit_drafts_design_version_id_room_id', [
  'designVersionId',
  'roomId',
])
@Check('chk_room_edit_drafts_status', sqlIn('status', ROOM_DRAFT_STATUSES))
export class RoomEditDraft {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_room_edit_drafts',
  })
  id: string;

  @Column({ name: 'design_version_id', type: 'uuid' })
  designVersionId: string;

  @ManyToOne(() => DesignVersion, { nullable: false })
  @JoinColumn({
    name: 'design_version_id',
    foreignKeyConstraintName: 'fk_room_edit_drafts_design_version_id',
  })
  designVersion?: Relation<DesignVersion>;

  @Column({ name: 'room_id', type: 'uuid' })
  roomId: string;

  @ManyToOne(() => Room, { nullable: false })
  @JoinColumn({
    name: 'room_id',
    foreignKeyConstraintName: 'fk_room_edit_drafts_room_id',
  })
  room?: Relation<Room>;

  @Column({ name: 'designer_id', type: 'uuid' })
  designerId: string;

  @ManyToOne(() => DesignerProfile, { nullable: false })
  @JoinColumn({
    name: 'designer_id',
    referencedColumnName: 'userId',
    foreignKeyConstraintName: 'fk_room_edit_drafts_designer_id',
  })
  designer?: Relation<DesignerProfile>;

  @Column({ name: 'changes', type: 'jsonb' })
  changes: RoomDraftChanges;

  @Column({ name: 'status', type: 'varchar', length: 10, default: 'DRAFT' })
  status: RoomDraftStatus;

  /** Khóa FileStorage của file DXF gốc Member upload lần gần nhất (để tra lại, không dùng làm file version). */
  @Column({
    name: 'source_file_key',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  sourceFileKey: string | null;

  @Column({
    name: 'source_file_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  sourceFileName: string | null;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  get layoutChanges(): DraftLayoutChange[] {
    return this.changes.layoutChanges ?? [];
  }

  hasEdits(): boolean {
    return (
      this.changes.selections.length +
        this.changes.overrides.length +
        this.layoutChanges.length >
      0
    );
  }

  /**
   * Chuyển `layoutChanges` sang version mới (Lead upload lại, hoặc gộp nháp khác). Khóa món `(floor_id, handle)`.
   * MOVE / DELETE: món mất → `ELEMENT_REMOVED`; vị trí / block đổi so với bản cũ → `ELEMENT_CHANGED`;
   * DELETE mà món không còn thuộc phòng, MOVE / ADD mà điểm mới không còn trong phòng → `ROOM_CHANGED`.
   * Trả các thay đổi bị bỏ (đã ghi vào `droppedChanges`).
   */
  carryLayoutChanges(
    previous: ReadonlyMap<string, LayoutElementState>,
    next: ReadonlyMap<string, LayoutElementState>,
    roomAt: (floorId: string, at: { x: number; y: number }) => string | null,
  ): DroppedDraftChange[] {
    const dropped: DroppedDraftChange[] = [];
    const kept = this.layoutChanges.filter((c) => {
      const key = c.handle ? `${c.floorId}|${c.handle}` : null;
      const before = c.op === 'ADD' || !key ? undefined : previous.get(key);
      const after = c.op === 'ADD' || !key ? undefined : next.get(key);
      let reason: DroppedChangeReason | null = null;
      if (c.op !== 'ADD' && !after) reason = 'ELEMENT_REMOVED';
      else if (
        c.op !== 'ADD' &&
        (!before ||
          before.blockName !== after?.blockName ||
          JSON.stringify(before.position) !== JSON.stringify(after?.position))
      ) {
        reason = 'ELEMENT_CHANGED';
      } else if (c.op === 'DELETE' && after?.roomId !== this.roomId) {
        reason = 'ROOM_CHANGED';
      } else if (c.op !== 'DELETE' && roomAt(c.floorId, c.at) !== this.roomId) {
        reason = 'ROOM_CHANGED';
      }
      if (reason === null) return true;
      dropped.push({
        kind: 'LAYOUT',
        op: c.op,
        elementId: before?.id ?? '',
        floorId: c.floorId,
        dxfHandle: c.handle,
        productId: null,
        baseProductId: null,
        currentProductId: null,
        reason,
      });
      return false;
    });
    this.changes = {
      ...this.changes,
      layoutChanges: kept,
      droppedChanges: [...this.changes.droppedChanges, ...dropped],
    };
    return dropped;
  }

  markReady(): void {
    this.transitionTo('READY');
  }

  /** Member sửa lại nháp, hoặc nháp được chuyển sang version mới: cần xác nhận Ready lại. */
  backToDraft(): void {
    if (this.status !== 'DRAFT') this.transitionTo('DRAFT');
  }

  private transitionTo(next: RoomDraftStatus): void {
    if (!ROOM_DRAFT_STATUS_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_ROOM_DRAFT_STATUS_TRANSITION',
        `Không thể chuyển nháp từ ${this.status} sang ${next}`,
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }
}
