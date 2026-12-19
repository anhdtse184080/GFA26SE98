import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { Floor } from '../../apartments/entities/floor.entity.js';
import { Product } from '../../products/entities/product.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { DesignElement } from './design-element.entity.js';
import { DesignVersion } from './design-version.entity.js';

/** Chỉ comment gốc dùng trạng thái; câu trả lời (`parent_comment_id` khác null) bỏ qua giá trị này. */
export const COMMENT_STATUSES = ['OPEN', 'ADDRESSED', 'RESOLVED'] as const;
export type CommentStatus = (typeof COMMENT_STATUSES)[number];

/**
 * Quy tắc 14: OPEN → ADDRESSED (Designer tick khi có version mới) → RESOLVED (khách Accept)
 * hoặc về OPEN (khách "Not yet" kèm trả lời). RESOLVED là trạng thái cuối.
 */
const COMMENT_STATUS_TRANSITIONS: Readonly<
  Record<CommentStatus, readonly CommentStatus[]>
> = {
  OPEN: ['ADDRESSED'],
  ADDRESSED: ['RESOLVED', 'OPEN'],
  RESOLVED: [],
};

/**
 * Comment do hệ thống ghi thay người dùng (cột `system_kind`; comment người dùng viết = null).
 * `REOPEN_REASON`: lý do khách mở lại bản mặt bằng, ghi trên bản 2D mới ở trạng thái RESOLVED (bản ghi, không phải yêu
 * cầu sửa: không chặn duyệt).
 * `CHANGE_REQUEST`: lý do khách yêu cầu sửa bản thiết kế / đổi báo giá, ghi RESOLVED trên version được trả về để Lead đọc
 * ngay trong tab Comments (bản ghi, không chặn duyệt; yêu cầu sửa thật vẫn ở `revision_requests`).
 * `OVER_BUDGET_REASON` (v24): Lead gửi bản RENDER_3D vượt hạn mức ngân sách (≤ 30%) kèm lý do; ghi RESOLVED trên bản đó
 * để khách đọc (bản ghi, không chặn duyệt).
 */
export const COMMENT_SYSTEM_KINDS = [
  'REOPEN_REASON',
  'CHANGE_REQUEST',
  'OVER_BUDGET_REASON',
] as const;
export type CommentSystemKind = (typeof COMMENT_SYSTEM_KINDS)[number];

/** Loại comment suy ra từ dữ liệu, không lưu cột. */
export type CommentKind = 'ELEMENT' | 'POINT' | 'GENERAL';

/** Điểm ghim trên mặt bằng (mét). */
export interface PinPosition {
  x: number;
  y: number;
}

/**
 * Nhận xét trên version / vật thể, trả lời 1 tầng qua `parent_comment_id`. Log trao đổi: không xóa.
 * Loại comment suy ra: có `design_element_id` = theo món; chỉ có `pin_position` = chỗ trống; cả hai null = chung.
 */
@Entity({ name: 'comments' })
@Index('idx_comments_design_version_id', ['designVersionId'])
@Index('idx_comments_parent_comment_id', ['parentCommentId'])
@Index('idx_comments_design_element_id', ['designElementId'])
@Check('chk_comments_status', sqlIn('status', COMMENT_STATUSES))
@Check('chk_comments_system_kind', sqlIn('system_kind', COMMENT_SYSTEM_KINDS))
@Check('chk_comments_parent_comment_id', '"parent_comment_id" <> "id"')
export class Comment {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'pk_comments' })
  id: string;

  @Column({ name: 'design_version_id', type: 'uuid' })
  designVersionId: string;

  @ManyToOne(() => DesignVersion, { nullable: false })
  @JoinColumn({
    name: 'design_version_id',
    foreignKeyConstraintName: 'fk_comments_design_version_id',
  })
  designVersion?: Relation<DesignVersion>;

  @Column({ name: 'design_element_id', type: 'uuid', nullable: true })
  designElementId: string | null;

  @ManyToOne(() => DesignElement, { nullable: true })
  @JoinColumn({
    name: 'design_element_id',
    foreignKeyConstraintName: 'fk_comments_design_element_id',
  })
  designElement?: Relation<DesignElement> | null;

  /**
   * Tầng của comment: comment theo món = tầng của món, comment ghim = tầng ghim, comment chung = `null`.
   * Câu trả lời lấy theo comment gốc.
   */
  @Column({ name: 'floor_id', type: 'uuid', nullable: true })
  floorId: string | null;

  @ManyToOne(() => Floor, { nullable: true })
  @JoinColumn({
    name: 'floor_id',
    foreignKeyConstraintName: 'fk_comments_floor_id',
  })
  floor?: Relation<Floor> | null;

  @Column({ name: 'parent_comment_id', type: 'uuid', nullable: true })
  parentCommentId: string | null;

  @ManyToOne(() => Comment, { nullable: true })
  @JoinColumn({
    name: 'parent_comment_id',
    foreignKeyConstraintName: 'fk_comments_parent_comment_id',
  })
  parentComment?: Relation<Comment> | null;

  @Column({ name: 'author_id', type: 'uuid' })
  authorId: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'author_id',
    foreignKeyConstraintName: 'fk_comments_author_id',
  })
  author?: Relation<User>;

  @Column({ name: 'content', type: 'text' })
  content: string;

  @Column({ name: 'pin_position', type: 'jsonb', nullable: true })
  pinPosition: PinPosition | null;

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'OPEN' })
  status: CommentStatus;

  /** Designer tick "đã xử lý ở version N" (cùng dự án, cùng `version_type`). */
  @Column({ name: 'addressed_in_version_id', type: 'uuid', nullable: true })
  addressedInVersionId: string | null;

  @ManyToOne(() => DesignVersion, { nullable: true })
  @JoinColumn({
    name: 'addressed_in_version_id',
    foreignKeyConstraintName: 'fk_comments_addressed_in_version_id',
  })
  addressedInVersion?: Relation<DesignVersion> | null;

  /** Khách thử mẫu khác rồi gửi yêu cầu đổi; Designer áp dụng thì tạo version `EDIT`. */
  @Column({ name: 'proposed_product_id', type: 'uuid', nullable: true })
  proposedProductId: string | null;

  @ManyToOne(() => Product, { nullable: true })
  @JoinColumn({
    name: 'proposed_product_id',
    foreignKeyConstraintName: 'fk_comments_proposed_product_id',
  })
  proposedProduct?: Relation<Product> | null;

  /** Comment hệ thống ghi (vd lý do mở lại mặt bằng); comment người dùng viết = null. */
  @Column({ name: 'system_kind', type: 'varchar', length: 30, nullable: true })
  systemKind: CommentSystemKind | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  get kind(): CommentKind {
    if (this.designElementId !== null) return 'ELEMENT';
    if (this.pinPosition !== null) return 'POINT';
    return 'GENERAL';
  }

  isRoot(): boolean {
    return this.parentCommentId === null;
  }

  /** Designer: đã xử lý ở version `versionId` (service kiểm tra cùng dự án, cùng `version_type`, mới hơn). */
  markAddressed(versionId: string): void {
    this.transitionTo('ADDRESSED');
    this.addressedInVersionId = versionId;
    this.addressedInVersion = undefined;
  }

  /** Khách Accept. */
  resolve(): void {
    this.transitionTo('RESOLVED');
  }

  /** Khách "Not yet": về OPEN, bỏ đánh dấu version đã xử lý (câu trả lời do service tạo). */
  reopen(): void {
    this.transitionTo('OPEN');
    this.addressedInVersionId = null;
    this.addressedInVersion = undefined;
  }

  private transitionTo(next: CommentStatus): void {
    if (
      !this.isRoot() ||
      !COMMENT_STATUS_TRANSITIONS[this.status].includes(next)
    ) {
      throw new BusinessRuleError(
        'INVALID_COMMENT_STATUS_TRANSITION',
        this.isRoot()
          ? `Không thể chuyển comment từ ${this.status} sang ${next}`
          : 'Chỉ comment gốc có trạng thái, câu trả lời thì không',
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }
}
