import { Injectable } from '@nestjs/common';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { isUniqueViolation } from '../../database/postgres/unique-violation.js';
import { TransactionContext } from '../../database/transaction-context.js';
import {
  type PaymentGatewayName,
  PaymentTransaction,
  type PaymentTransactionStatus,
} from './entities/payment-transaction.entity.js';

/** Lọc lịch sử giao dịch; `customerId` / `staffId` = phạm vi theo dự án của actor. */
export interface PaymentTransactionFilter {
  customerId?: string;
  staffId?: string;
  projectId?: string;
  contractId?: string;
  status?: PaymentTransactionStatus;
}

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

  /** Giao dịch của mọi đợt trong một hợp đồng, mới nhất trước (kèm đợt, hợp đồng, dự án, người trả). */
  findByContract(
    contractId: string,
    status?: PaymentTransactionStatus,
  ): Promise<PaymentTransaction[]> {
    return this.historyQuery({ contractId, status }).getMany();
  }

  /** Lịch sử giao dịch theo phạm vi, mới nhất trước (kèm đợt, hợp đồng, dự án, người trả). */
  async search(
    filter: PaymentTransactionFilter,
    page: PageRequest,
  ): Promise<Paginated<PaymentTransaction>> {
    const [items, total] = await this.historyQuery(filter)
      .skip((page.page - 1) * page.limit)
      .take(page.limit)
      .getManyAndCount();
    return { items, page: page.page, limit: page.limit, total };
  }

  private historyQuery(filter: PaymentTransactionFilter) {
    const qb = this.repo
      .createQueryBuilder('t')
      .innerJoinAndSelect('t.milestone', 'm')
      .innerJoinAndSelect('m.contract', 'c')
      .innerJoinAndSelect('c.project', 'p')
      .leftJoin('t.payer', 'u')
      .addSelect(['u.id', 'u.fullName'])
      .orderBy('t.createdAt', 'DESC')
      .addOrderBy('t.id', 'DESC');
    if (filter.customerId) {
      qb.andWhere('p.customerId = :customerId', {
        customerId: filter.customerId,
      });
    }
    if (filter.staffId) {
      qb.andWhere('p.staffId = :staffId', { staffId: filter.staffId });
    }
    if (filter.projectId) {
      qb.andWhere('p.id = :projectId', { projectId: filter.projectId });
    }
    if (filter.contractId) {
      qb.andWhere('c.id = :contractId', { contractId: filter.contractId });
    }
    if (filter.status) {
      qb.andWhere('t.status = :status', { status: filter.status });
    }
    return qb;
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
