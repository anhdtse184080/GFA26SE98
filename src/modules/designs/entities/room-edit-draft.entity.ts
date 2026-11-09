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

export const DROPPED_CHANGE_KINDS = ['SELECTION', 'OVERRIDES'] as const;
export type DroppedChangeKind = (typeof DROPPED_CHANGE_KINDS)[number];
export const DROPPED_CHANGE_REASONS = [
  'PRODUCT_CHANGED',
  'ELEMENT_REMOVED',
  'ROOM_CHANGED',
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
}

/** `room_edit_drafts.changes`, khóa camelCase (DB_CONTEXT §5). */
export interface RoomDraftChanges {
  selections: DraftSelection[];
  overrides: DraftOverride[];
  /** Comment Member cho là đã xử lý: chỉ để Lead tick sẵn khi Merge, không tự ADDRESS. */
  addressedCommentIds: string[];
  droppedChanges: DroppedDraftChange[];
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

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  hasEdits(): boolean {
    return this.changes.selections.length + this.changes.overrides.length > 0;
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
