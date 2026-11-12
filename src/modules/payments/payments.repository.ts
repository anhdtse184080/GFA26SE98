import { Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../../database/postgres/unique-violation.js';
import { TransactionContext } from '../../database/transaction-context.js';
import {
  type PaymentGatewayName,
  PaymentTransaction,
} from './entities/payment-transaction.entity.js';

export type NewPaymentTransaction = Pick<
  PaymentTransaction,
  | 'milestoneId'
  | 'type'
  | 'amount'
  | 'payerId'
  | 'gateway'
  | 'gatewayTxnRef'
  | 'status'
>;

/** `payment_transactions` (vòng đời riêng, không xóa). */
@Injectable()
export class PaymentsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(PaymentTransaction);
  }

  findById(id: string): Promise<PaymentTransaction | null> {
    return this.repo.findOne({ where: { id } });
  }

  /** Khóa dòng giao dịch đến hết transaction. */
  findByIdForUpdate(id: string): Promise<PaymentTransaction | null> {
    return this.repo.findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  findByGatewayRef(
    gateway: PaymentGatewayName,
    gatewayTxnRef: string,
  ): Promise<PaymentTransaction | null> {
    return this.repo.findOne({ where: { gateway, gatewayTxnRef } });
  }

  findPendingByMilestone(milestoneId: string): Promise<PaymentTransaction[]> {
    return this.repo.find({
      where: { milestoneId, status: 'PENDING' },
      order: { createdAt: 'ASC' },
    });
  }

  /** Trùng mã đơn của cổng (UQ gateway + gateway_txn_ref) → `null`. */
  async create(
    transaction: NewPaymentTransaction,
  ): Promise<PaymentTransaction | null> {
    try {
      return await this.repo.save(this.repo.create(transaction));
    } catch (error) {
      if (isUniqueViolation(error, 'uq_payment_transactions_gateway_txn_ref')) {
        return null;
      }
      throw error;
    }
  }

  /** Ghi trạng thái kết thúc của giao dịch. */
  async saveStatus(transaction: PaymentTransaction): Promise<void> {
    await this.repo.update(
      { id: transaction.id },
      {
        status: transaction.status,
        note: transaction.note,
        completedAt: transaction.completedAt,
      },
    );
  }
}
