import { Injectable } from '@nestjs/common';
import { escapeLike } from '../../database/postgres/escape-like.js';
import { TransactionContext } from '../../database/transaction-context.js';
import {
  ContactInquiry,
  type ContactInquiryStatus,
  type ContactInquiryTopic,
} from './entities/contact-inquiry.entity.js';

export interface ContactInquirySearchFilter {
  status?: ContactInquiryStatus;
  topic?: ContactInquiryTopic;
  /** Tìm trong họ tên / email / nội dung (ILIKE). */
  keyword?: string;
  assigneeId?: string;
  limit: number;
}

/** `contact_inquiries`. Không có `delete` (giữ làm lịch sử, spam đánh dấu SPAM). */
@Injectable()
export class ContactInquiriesRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(ContactInquiry);
  }

  /** Kèm người xử lý. */
  findById(id: string): Promise<ContactInquiry | null> {
    return this.repo.findOne({ where: { id }, relations: { assignee: true } });
  }

  /** Mới nhất trước, tối đa `limit` dòng; `total` = số dòng khớp bộ lọc. */
  async search(
    filter: ContactInquirySearchFilter,
  ): Promise<{ items: ContactInquiry[]; total: number }> {
    const qb = this.repo
      .createQueryBuilder('i')
      .leftJoinAndSelect('i.assignee', 'a');
    if (filter.status) {
      qb.andWhere('i.status = :status', { status: filter.status });
    }
    if (filter.topic) {
      qb.andWhere('i.topic = :topic', { topic: filter.topic });
    }
    if (filter.assigneeId) {
      qb.andWhere('i.assigneeId = :assigneeId', {
        assigneeId: filter.assigneeId,
      });
    }
    if (filter.keyword) {
      qb.andWhere(
        '(i.fullName ILIKE :keyword OR i.email ILIKE :keyword OR i.message ILIKE :keyword)',
        { keyword: `%${escapeLike(filter.keyword)}%` },
      );
    }
    const [items, total] = await qb
      .orderBy('i.createdAt', 'DESC')
      .addOrderBy('i.id', 'ASC')
      .take(filter.limit)
      .getManyAndCount();
    return { items, total };
  }

  /** Số yêu cầu theo trạng thái trên toàn hộp thư (không theo bộ lọc); trạng thái không có dòng thì vắng mặt. */
  async countByStatus(): Promise<
    Partial<Record<ContactInquiryStatus, number>>
  > {
    const rows = await this.repo
      .createQueryBuilder('i')
      .select('i.status', 'status')
      .addSelect('COUNT(*)::int', 'count')
      .groupBy('i.status')
      .getRawMany<{ status: ContactInquiryStatus; count: number }>();
    return Object.fromEntries(rows.map((r) => [r.status, Number(r.count)]));
  }

  save(inquiry: ContactInquiry): Promise<ContactInquiry> {
    return this.repo.save(inquiry);
  }

  countCreatedSince(since: Date): Promise<number> {
    return this.repo
      .createQueryBuilder('i')
      .where('i.createdAt >= :since', { since })
      .getCount();
  }

  /** Mới nhất trước. */
  findLatest(limit: number): Promise<ContactInquiry[]> {
    return this.repo.find({
      order: { createdAt: 'DESC', id: 'ASC' },
      take: limit,
    });
  }
}
