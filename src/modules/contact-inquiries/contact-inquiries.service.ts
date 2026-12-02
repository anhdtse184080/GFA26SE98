import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { NotFoundError } from '../../common/errors/index.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import { ContactInquiriesRepository } from './contact-inquiries.repository.js';
import {
  CONTACT_INQUIRY_STATUSES,
  ContactInquiry,
  type ContactInquiryPropertyType,
  type ContactInquiryStatus,
  type ContactInquiryTopic,
} from './entities/contact-inquiry.entity.js';

export const CONTACT_INQUIRY_RECEIVED_MESSAGE =
  'Cảm ơn bạn đã liên hệ, chúng tôi sẽ phản hồi trong thời gian sớm nhất';

export interface CreateContactInquiryInput {
  fullName: string;
  email: string;
  phone: string | null;
  topic: ContactInquiryTopic;
  propertyType: ContactInquiryPropertyType | null;
  message: string;
  /** Honeypot. */
  website: string | null;
}

export interface ContactInquiryListFilter {
  status?: ContactInquiryStatus;
  topic?: ContactInquiryTopic;
  q?: string;
  mine?: boolean;
  limit: number;
}

export interface ContactInquiryList {
  items: ContactInquiry[];
  total: number;
  counts: Record<ContactInquiryStatus, number>;
}

export interface UpdateContactInquiryInput {
  status?: ContactInquiryStatus;
  staffNote?: string | null;
  assignToMe?: boolean;
}

/**
 * Hộp thư liên hệ (DB_CONTEXT v19): khách vãng lai gửi form công khai, Staff / Admin xem và xử lý.
 * Không gửi email báo đã nhận: form công khai, ai cũng nhập được email người khác (dễ bị dùng để spam).
 * Chưa làm: tạo dự án từ yêu cầu.
 */
@Injectable()
export class ContactInquiriesService {
  private readonly logger = new Logger(ContactInquiriesService.name);

  constructor(
    private readonly inquiries: ContactInquiriesRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Lưu yêu cầu `NEW`. Honeypot có giá trị → không lưu, trả cùng thông báo như thành công. */
  async create(input: CreateContactInquiryInput): Promise<{ message: string }> {
    if (input.website && input.website.trim() !== '') {
      this.logger.warn('Bỏ qua yêu cầu liên hệ có honeypot (bot)');
      return { message: CONTACT_INQUIRY_RECEIVED_MESSAGE };
    }
    const inquiry = Object.assign(new ContactInquiry(), {
      fullName: input.fullName,
      email: input.email,
      phone: input.phone,
      topic: input.topic,
      propertyType: input.propertyType,
      message: input.message,
      status: 'NEW',
      assigneeId: null,
      staffNote: null,
      handledAt: null,
    } satisfies Partial<ContactInquiry>);
    await this.inquiries.save(inquiry);
    return { message: CONTACT_INQUIRY_RECEIVED_MESSAGE };
  }

  /** Danh sách mới nhất trước; `counts` tính trên toàn hộp thư. `mine` → người xử lý là người gọi. */
  async list(
    filter: ContactInquiryListFilter,
    actor: AuthUser,
  ): Promise<ContactInquiryList> {
    const [{ items, total }, raw] = await Promise.all([
      this.inquiries.search({
        status: filter.status,
        topic: filter.topic,
        keyword: filter.q || undefined,
        assigneeId: filter.mine ? actor.id : undefined,
        limit: filter.limit,
      }),
      this.inquiries.countByStatus(),
    ]);
    const counts = Object.fromEntries(
      CONTACT_INQUIRY_STATUSES.map((s) => [s, raw[s] ?? 0]),
    ) as Record<ContactInquiryStatus, number>;
    return { items, total, counts };
  }

  /** @throws NotFoundError `CONTACT_INQUIRY_NOT_FOUND` */
  get(id: string): Promise<ContactInquiry> {
    return this.getOrThrow(id);
  }

  /**
   * Đổi trạng thái (RESOLVED / SPAM ghi `handledAt`, mở lại thì bỏ), ghi chú, nhận xử lý. `assignToMe` với yêu cầu
   * NEW mà không gửi `status` → IN_PROGRESS.
   * @throws NotFoundError `CONTACT_INQUIRY_NOT_FOUND`
   */
  async update(
    id: string,
    input: UpdateContactInquiryInput,
    actor: AuthUser,
  ): Promise<ContactInquiry> {
    const inquiry = await this.getOrThrow(id);
    const now = this.clock.now();
    if (input.assignToMe) inquiry.assignTo(actor.id, now);
    if (input.status) inquiry.changeStatus(input.status, now);
    if (input.staffNote !== undefined) {
      const note = input.staffNote?.trim() ?? '';
      inquiry.staffNote = note === '' ? null : note;
    }
    await this.inquiries.save(inquiry);
    return this.getOrThrow(id);
  }

  private async getOrThrow(id: string): Promise<ContactInquiry> {
    const inquiry = await this.inquiries.findById(id);
    if (!inquiry) {
      throw new NotFoundError(
        'CONTACT_INQUIRY_NOT_FOUND',
        'Không tìm thấy yêu cầu liên hệ',
        { contactInquiryId: id },
      );
    }
    return inquiry;
  }

  // ---------- thống kê (dashboard Admin) ----------

  /** Số yêu cầu theo trạng thái (trạng thái không có dòng thì vắng mặt) và số gửi từ `since`. */
  async getInquiryStats(since: Date): Promise<{
    byStatus: Partial<Record<ContactInquiryStatus, number>>;
    createdSince: number;
  }> {
    const [byStatus, createdSince] = await Promise.all([
      this.inquiries.countByStatus(),
      this.inquiries.countCreatedSince(since),
    ]);
    return { byStatus, createdSince };
  }

  /** `limit` yêu cầu mới nhất. */
  listLatest(limit: number): Promise<ContactInquiry[]> {
    return this.inquiries.findLatest(limit);
  }
}
