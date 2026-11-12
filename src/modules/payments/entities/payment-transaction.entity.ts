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
  Unique,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { PaymentMilestone } from '../../contracts/entities/payment-milestone.entity.js';
import { User } from '../../users/entities/user.entity.js';

export const PAYMENT_TRANSACTION_TYPES = ['PAYMENT', 'REFUND'] as const;
export type PaymentTransactionType = (typeof PAYMENT_TRANSACTION_TYPES)[number];

export const PAYMENT_GATEWAYS = ['VNPAY', 'PAYOS', 'BANK_TRANSFER'] as const;
export type PaymentGatewayName = (typeof PAYMENT_GATEWAYS)[number];

export const PAYMENT_TRANSACTION_STATUSES = [
  'PENDING',
  'SUCCESS',
  'FAILED',
] as const;
export type PaymentTransactionStatus =
  (typeof PAYMENT_TRANSACTION_STATUSES)[number];

/** Chuyển trạng thái hợp lệ (DB_CONTEXT §4.4). `SUCCESS`, `FAILED` là trạng thái cuối. */
export const PAYMENT_TRANSACTION_STATUS_TRANSITIONS: Readonly<
  Record<PaymentTransactionStatus, readonly PaymentTransactionStatus[]>
> = {
  PENDING: ['SUCCESS', 'FAILED'],
  SUCCESS: [],
  FAILED: [],
};

/**
 * Giao dịch qua cổng thanh toán của một đợt (DB_CONTEXT §4.4). Vòng đời riêng, không xóa.
 * PayOS: `gateway_txn_ref` = `orderCode` (số nguyên, duy nhất theo cổng).
 */
@Entity({ name: 'payment_transactions' })
@Unique('uq_payment_transactions_gateway_txn_ref', ['gateway', 'gatewayTxnRef'])
@Index('idx_payment_transactions_milestone_id', ['milestoneId'])
@Index('idx_payment_transactions_payer_id', ['payerId'])
@Check(
  'chk_payment_transactions_type',
  sqlIn('type', PAYMENT_TRANSACTION_TYPES),
)
@Check('chk_payment_transactions_gateway', sqlIn('gateway', PAYMENT_GATEWAYS))
@Check(
  'chk_payment_transactions_status',
  sqlIn('status', PAYMENT_TRANSACTION_STATUSES),
)
@Check('chk_payment_transactions_amount', '"amount" > 0')
export class PaymentTransaction {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_payment_transactions',
  })
  id: string;

  @Column({ name: 'milestone_id', type: 'uuid' })
  milestoneId: string;

  @ManyToOne(() => PaymentMilestone, { nullable: false })
  @JoinColumn({
    name: 'milestone_id',
    foreignKeyConstraintName: 'fk_payment_transactions_milestone_id',
  })
  milestone?: Relation<PaymentMilestone>;

  @Column({ name: 'type', type: 'varchar', length: 20 })
  type: PaymentTransactionType;

  /** VND, NUMERIC(15,2) → string. */
  @Column({ name: 'amount', type: 'numeric', precision: 15, scale: 2 })
  amount: string;

  @Column({ name: 'payer_id', type: 'uuid', nullable: true })
  payerId: string | null;

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({
    name: 'payer_id',
    foreignKeyConstraintName: 'fk_payment_transactions_payer_id',
  })
  payer?: Relation<User> | null;

  @Column({ name: 'gateway', type: 'varchar', length: 20 })
  gateway: PaymentGatewayName;

  @Column({
    name: 'gateway_txn_ref',
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  gatewayTxnRef: string | null;

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'PENDING' })
  status: PaymentTransactionStatus;

  @Column({ name: 'note', type: 'text', nullable: true })
  note: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  isPending(): boolean {
    return this.status === 'PENDING';
  }

  /** Cổng báo thanh toán thành công: PENDING → SUCCESS. */
  succeed(now: Date, note: string | null): void {
    this.transitionTo('SUCCESS');
    this.completedAt = now;
    this.note = note;
  }

  /** Hủy / hết hạn / sai số tiền / thay bằng link mới: PENDING → FAILED. */
  fail(now: Date, note: string): void {
    this.transitionTo('FAILED');
    this.completedAt = now;
    this.note = note;
  }

  private transitionTo(next: PaymentTransactionStatus): void {
    if (!PAYMENT_TRANSACTION_STATUS_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_PAYMENT_TRANSACTION_STATUS_TRANSITION',
        `Không thể chuyển giao dịch từ ${this.status} sang ${next}`,
        { transactionId: this.id, from: this.status, to: next },
      );
    }
    this.status = next;
  }
}
