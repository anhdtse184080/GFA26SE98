import type { ContactInquiryList } from '../contact-inquiries.service.js';
import type {
  ContactInquiry,
  ContactInquiryPropertyType,
  ContactInquiryStatus,
  ContactInquiryTopic,
} from '../entities/contact-inquiry.entity.js';

export class ContactInquiryAssigneeResponseDto {
  id: string;
  fullName: string;
}

export class ContactInquiryResponseDto {
  id: string;
  fullName: string;
  email: string;
  phone: string | null;
  topic: ContactInquiryTopic;
  propertyType: ContactInquiryPropertyType | null;
  message: string;
  status: ContactInquiryStatus;
  assignee: ContactInquiryAssigneeResponseDto | null;
  staffNote: string | null;
  handledAt: string | null;
  createdAt: string;
  updatedAt: string;

  static from(i: ContactInquiry): ContactInquiryResponseDto {
    return Object.assign(new ContactInquiryResponseDto(), {
      id: i.id,
      fullName: i.fullName,
      email: i.email,
      phone: i.phone,
      topic: i.topic,
      propertyType: i.propertyType,
      message: i.message,
      status: i.status,
      assignee: i.assignee
        ? { id: i.assignee.id, fullName: i.assignee.fullName }
        : null,
      staffNote: i.staffNote,
      handledAt: i.handledAt?.toISOString() ?? null,
      createdAt: i.createdAt.toISOString(),
      updatedAt: i.updatedAt.toISOString(),
    });
  }
}

export class ContactInquiryListResponseDto {
  items: ContactInquiryResponseDto[];
  /** Số dòng khớp bộ lọc. */
  total: number;
  /** Số yêu cầu theo trạng thái trên toàn hộp thư (không theo bộ lọc). */
  counts: Record<ContactInquiryStatus, number>;

  static from(list: ContactInquiryList): ContactInquiryListResponseDto {
    return Object.assign(new ContactInquiryListResponseDto(), {
      items: list.items.map((i) => ContactInquiryResponseDto.from(i)),
      total: list.total,
      counts: list.counts,
    });
  }
}

export class ContactInquiryCreatedResponseDto {
  message: string;
}
