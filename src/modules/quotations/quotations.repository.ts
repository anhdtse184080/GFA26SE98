import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { TransactionContext } from '../../database/transaction-context.js';
import { QuotationItem } from './entities/quotation-item.entity.js';
import {
  Quotation,
  type QuotationStatus,
} from './entities/quotation.entity.js';

/** `quotations` + `quotation_items` (dòng luôn ghi cùng báo giá). */
@Injectable()
export class QuotationsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(Quotation);
  }

  private get items() {
    return this.tx.manager.getRepository(QuotationItem);
  }

  /** Kèm `designVersion` (để biết dự án). */
  findById(id: string): Promise<Quotation | null> {
    return this.repo.findOne({
      where: { id },
      relations: { designVersion: true },
    });
  }

  /** Khóa dòng báo giá (`FOR UPDATE`) đến hết transaction. */
  findByIdForUpdate(id: string): Promise<Quotation | null> {
    return this.repo.findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /** Dòng báo giá, kèm nhà cung cấp; xếp theo nhóm rồi tên. */
  findItems(quotationId: string): Promise<QuotationItem[]> {
    return this.items.find({
      where: { quotationId },
      relations: { supplier: true },
      order: { costCategory: 'ASC', productNameSnapshot: 'ASC', id: 'ASC' },
    });
  }

  /** Báo giá của dự án (qua `design_versions.project_id`), `revision_no` giảm dần, bỏ các trạng thái `excludeStatuses`. */
  listByProject(
    projectId: string,
    excludeStatuses: readonly QuotationStatus[] = [],
  ): Promise<Quotation[]> {
    const qb = this.repo
      .createQueryBuilder('q')
      .innerJoin('q.designVersion', 'v')
      .where('v.project_id = :projectId', { projectId })
      .orderBy('q.revision_no', 'DESC');
    if (excludeStatuses.length > 0) {
      qb.andWhere('q.status NOT IN (:...excluded)', {
        excluded: excludeStatuses,
      });
    }
    return qb.getMany();
  }

  /** Báo giá mới nhất (`revision_no` lớn nhất) của dự án, khóa dòng (`FOR UPDATE`) đến hết transaction; chưa có → `null`. */
  findLatestByProjectForUpdate(projectId: string): Promise<Quotation | null> {
    return this.repo
      .createQueryBuilder('q')
      .innerJoin('q.designVersion', 'v')
      .where('v.project_id = :projectId', { projectId })
      .orderBy('q.revision_no', 'DESC')
      .limit(1)
      .setLock('pessimistic_write', undefined, ['q'])
      .getOne();
  }

  /** `revision_no` lớn nhất của dự án; chưa có báo giá → 0. */
  async maxRevisionNoByProject(projectId: string): Promise<number> {
    const row = await this.repo
      .createQueryBuilder('q')
      .innerJoin('q.designVersion', 'v')
      .where('v.project_id = :projectId', { projectId })
      .select('MAX(q.revision_no)', 'max')
      .getRawOne<{ max: number | null }>();
    return Number(row?.max ?? 0);
  }

  /** Số báo giá ở trạng thái `status` trỏ tới một trong các version `designVersionIds`; danh sách rỗng → 0. */
  countByVersionIdsAndStatus(
    designVersionIds: readonly string[],
    status: QuotationStatus,
  ): Promise<number> {
    if (!designVersionIds.length) return Promise.resolve(0);
    return this.repo.count({
      where: { designVersionId: In([...designVersionIds]), status },
    });
  }

  async existsAcceptedByProject(projectId: string): Promise<boolean> {
    const count = await this.repo
      .createQueryBuilder('q')
      .innerJoin('q.designVersion', 'v')
      .where('v.project_id = :projectId', { projectId })
      .andWhere("q.status = 'ACCEPTED'")
      .getCount();
    return count > 0;
  }

  /** Báo giá ACCEPTED trỏ tới version (bản bàn giao); không có → `null`. */
  findAcceptedByVersion(designVersionId: string): Promise<Quotation | null> {
    return this.repo.findOne({
      where: { designVersionId, status: 'ACCEPTED' },
    });
  }

  /** Báo giá ACCEPTED của dự án (bản bàn giao; mỗi dự án tối đa một), mới nhất trước; không có → `null`. */
  findAcceptedByProject(projectId: string): Promise<Quotation | null> {
    return this.repo
      .createQueryBuilder('q')
      .innerJoin('q.designVersion', 'v')
      .where('v.project_id = :projectId', { projectId })
      .andWhere("q.status = 'ACCEPTED'")
      .orderBy('q.revision_no', 'DESC')
      .getOne();
  }

  /** Tạo báo giá kèm dòng. */
  create(quotation: Quotation): Promise<Quotation> {
    return this.repo.save(quotation);
  }

  /** Chỉ ghi trạng thái, hạn hiệu lực, thời điểm chấp nhận. */
  async saveState(quotation: Quotation): Promise<void> {
    await this.repo.update(
      { id: quotation.id },
      {
        status: quotation.status,
        validUntil: quotation.validUntil,
        acceptedAt: quotation.acceptedAt,
      },
    );
  }

  // ---------- thống kê (dashboard Admin) ----------

  /** Số báo giá và tổng `total_amount` theo trạng thái; trạng thái không có báo giá thì vắng mặt. */
  async sumTotalAmountByStatus(): Promise<
    Partial<Record<QuotationStatus, { count: number; total: string }>>
  > {
    const rows = await this.repo
      .createQueryBuilder('q')
      .select('q.status', 'key')
      .addSelect('COUNT(*)::int', 'count')
      .addSelect('SUM(q.totalAmount)::text', 'total')
      .groupBy('q.status')
      .getRawMany<{ key: QuotationStatus; count: number; total: string }>();
    return Object.fromEntries(
      rows.map((r) => [r.key, { count: Number(r.count), total: r.total }]),
    );
  }
}
