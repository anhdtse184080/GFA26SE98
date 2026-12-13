import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { DesignVersion } from '../../designs/entities/design-version.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { QuotationItem } from './quotation-item.entity.js';

export const QUOTATION_STATUSES = [
  'DRAFT',
  'SENT',
  'CHANGES_REQUESTED',
  'ACCEPTED',
  'EXPIRED',
] as const;
export type QuotationStatus = (typeof QUOTATION_STATUSES)[number];

/**
 * Lý do báo giá CHANGES_REQUESTED bị hủy, suy ra (không lưu cột): `LAYOUT_REOPENED` = khách mở lại bản mặt bằng
 * (không ghi `revision_requests`); khách yêu cầu đổi báo giá luôn ghi một `revision_requests` cùng transaction → null.
 */
export type QuotationCancelReason = 'LAYOUT_REOPENED';

/**
 * Chuyển trạng thái hợp lệ. `EXPIRED` chưa có job (chỉ khai báo). `ACCEPTED`, `CHANGES_REQUESTED`, `EXPIRED` là
 * trạng thái cuối: khách yêu cầu đổi thì lần duyệt Products sau tạo quotation mới (`revision_no + 1`).
 * `DRAFT → CHANGES_REQUESTED`: khách mở lại mặt bằng khi dự án QUOTING mà Staff chưa gửi báo giá (báo giá nháp bị hủy).
 */
const QUOTATION_STATUS_TRANSITIONS: Readonly<
  Record<QuotationStatus, readonly QuotationStatus[]>
> = {
  DRAFT: ['SENT', 'CHANGES_REQUESTED'],
  SENT: ['ACCEPTED', 'CHANGES_REQUESTED', 'EXPIRED'],
  CHANGES_REQUESTED: [],
  ACCEPTED: [],
  EXPIRED: [],
};

/** Nhóm của `cost_breakdown` (nhóm dự toán của danh mục + phí thiết kế). */
export const COST_BREAKDOWN_KEYS = [
  'FURNITURE',
  'FINISHING',
  'LIGHTING',
  'DECOR',
  'DESIGN_FEE',
  'OTHER',
] as const;
export type CostBreakdownKey = (typeof COST_BREAKDOWN_KEYS)[number];

/** `quotations.cost_breakdown` (JSONB): tổng tiền từng nhóm, VND dạng string 2 chữ số thập phân. */
export type CostBreakdown = Record<CostBreakdownKey, string>;

/** Số ngày hiệu lực mặc định khi Staff gửi mà chưa đặt `valid_until`. */
export const DEFAULT_QUOTATION_VALID_DAYS = 14;

/**
 * Báo giá tổng của bản RENDER_3D đã duyệt (DB_CONTEXT §4.6, §6 quy tắc 9, 10): tạo tự động (DRAFT) trong transaction
 * khách duyệt Products. Tiền là snapshot lúc tạo; `pdf_url` không dùng (PDF sinh lúc tải).
 * `revision_no` tăng theo dự án (qua `design_versions.project_id`); `quotation_no` = `Q-<mã dự án>-<revision_no>`.
 */
@Entity({ name: 'quotations' })
@Unique('uq_quotations_quotation_no', ['quotationNo'])
@Index('idx_quotations_design_version_id', ['designVersionId'])
@Check('chk_quotations_status', sqlIn('status', QUOTATION_STATUSES))
@Check('chk_quotations_revision_no', '"revision_no" >= 1')
export class Quotation {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'pk_quotations' })
  id: string;

  @Column({ name: 'design_version_id', type: 'uuid' })
  designVersionId: string;

  @ManyToOne(() => DesignVersion, { nullable: false })
  @JoinColumn({
    name: 'design_version_id',
    foreignKeyConstraintName: 'fk_quotations_design_version_id',
  })
  designVersion?: Relation<DesignVersion>;

  @Column({ name: 'quotation_no', type: 'varchar', length: 30 })
  quotationNo: string;

  @Column({ name: 'revision_no', type: 'integer' })
  revisionNo: number;

  /** VND, NUMERIC(15,2) → string; tính bằng decimal.js. */
  @Column({
    name: 'products_subtotal',
    type: 'numeric',
    precision: 15,
    scale: 2,
  })
  productsSubtotal: string;

  @Column({ name: 'design_fee', type: 'numeric', precision: 15, scale: 2 })
  designFee: string;

  @Column({ name: 'total_amount', type: 'numeric', precision: 15, scale: 2 })
  totalAmount: string;

  @Column({ name: 'cost_breakdown', type: 'jsonb' })
  costBreakdown: CostBreakdown;

  @Column({
    name: 'budget_min_snapshot',
    type: 'numeric',
    precision: 15,
    scale: 2,
  })
  budgetMinSnapshot: string;

  @Column({
    name: 'budget_max_snapshot',
    type: 'numeric',
    precision: 15,
    scale: 2,
  })
  budgetMaxSnapshot: string;

  @Column({
    name: 'tolerance_percent_snapshot',
    type: 'numeric',
    precision: 5,
    scale: 2,
  })
  tolerancePercentSnapshot: string;

  /** `total_amount ≤ budget_max × (1 + tolerance/100)` (quy tắc 10). */
  @Column({ name: 'within_budget', type: 'boolean' })
  withinBudget: boolean;

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status: QuotationStatus;

  /** `YYYY-MM-DD` (giờ Việt Nam). */
  @Column({ name: 'valid_until', type: 'date', nullable: true })
  validUntil: string | null;

  /** Không dùng: PDF sinh lúc tải (`GET /quotations/:id/file?format=pdf`). */
  @Column({ name: 'pdf_url', type: 'varchar', length: 500, nullable: true })
  pdfUrl: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdById: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'created_by',
    foreignKeyConstraintName: 'fk_quotations_created_by',
  })
  createdBy?: Relation<User>;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'accepted_at', type: 'timestamptz', nullable: true })
  acceptedAt: Date | null;

  /** Không phải cột: repository suy ra (`QuotationsRepository.attachCancelReasons`); chưa nạp = undefined. */
  cancelReason?: QuotationCancelReason | null;

  @OneToMany(() => QuotationItem, (item) => item.quotation, { cascade: true })
  items?: Relation<QuotationItem>[];

  /** Khách chỉ thấy báo giá Staff đã gửi. */
  isVisibleToCustomer(): boolean {
    return this.status !== 'DRAFT';
  }

  /** Chỉ khi DRAFT. @throws BusinessRuleError `INVALID_QUOTATION_STATUS_TRANSITION` */
  updateValidUntil(validUntil: string | null): void {
    if (this.status !== 'DRAFT') {
      throw new BusinessRuleError(
        'INVALID_QUOTATION_STATUS_TRANSITION',
        'Chỉ sửa được báo giá đang ở trạng thái DRAFT',
        { status: this.status },
      );
    }
    this.validUntil = validUntil;
  }

  /**
   * Gia hạn báo giá khách chưa trả lời (kể cả đã hết hạn): chỉ khi SENT, hạn mới phải sau hạn hiện tại.
   * @throws BusinessRuleError `INVALID_QUOTATION_STATUS_TRANSITION` | `QUOTATION_VALID_UNTIL_NOT_LATER`
   */
  extendValidity(validUntil: string): void {
    if (this.status !== 'SENT') {
      throw new BusinessRuleError(
        'INVALID_QUOTATION_STATUS_TRANSITION',
        'Chỉ gia hạn được báo giá đã gửi và khách chưa trả lời',
        { status: this.status },
      );
    }
    if (this.validUntil && validUntil <= this.validUntil) {
      throw new BusinessRuleError(
        'QUOTATION_VALID_UNTIL_NOT_LATER',
        'Hạn mới phải sau hạn hiện tại của báo giá',
        { current: this.validUntil, validUntil },
      );
    }
    this.validUntil = validUntil;
  }

  /** DRAFT → SENT; chưa có hạn thì đặt `defaultValidUntil`. */
  send(defaultValidUntil: string): void {
    this.transitionTo('SENT');
    this.validUntil ??= defaultValidUntil;
  }

  /** SENT → ACCEPTED. */
  accept(at: Date): void {
    this.transitionTo('ACCEPTED');
    this.acceptedAt = at;
  }

  /**
   * SENT → CHANGES_REQUESTED (khách yêu cầu đổi báo giá, lý do ghi ở `revision_requests` của bản RENDER_3D; hoặc khách
   * mở lại mặt bằng từ QUOTING). DRAFT → CHANGES_REQUESTED chỉ khi khách mở lại mặt bằng (báo giá nháp bị hủy).
   */
  requestChanges(): void {
    this.transitionTo('CHANGES_REQUESTED');
  }

  private transitionTo(next: QuotationStatus): void {
    if (!QUOTATION_STATUS_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_QUOTATION_STATUS_TRANSITION',
        `Không thể chuyển báo giá từ ${this.status} sang ${next}`,
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }
}
