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
  UpdateDateColumn,
} from 'typeorm';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { User } from '../../users/entities/user.entity.js';

export const CONTACT_INQUIRY_STATUSES = [
  'NEW',
  'IN_PROGRESS',
  'RESOLVED',
  'SPAM',
] as const;
export type ContactInquiryStatus = (typeof CONTACT_INQUIRY_STATUSES)[number];

export const CONTACT_INQUIRY_TOPICS = [
  'NEW_PROJECT',
  'CONSULTATION',
  'PARTNERSHIP',
  'SUPPORT',
  'OTHER',
] as const;
export type ContactInquiryTopic = (typeof CONTACT_INQUIRY_TOPICS)[number];

export const CONTACT_INQUIRY_PROPERTY_TYPES = ['APARTMENT', 'HOUSE'] as const;
export type ContactInquiryPropertyType =
  (typeof CONTACT_INQUIRY_PROPERTY_TYPES)[number];

/** Trạng thái đã xử lý xong: chuyển sang thì ghi `handled_at`. */
const HANDLED_STATUSES: readonly ContactInquiryStatus[] = ['RESOLVED', 'SPAM'];

/**
 * Yêu cầu liên hệ gửi từ form công khai trên website (DB_CONTEXT v19). Staff / Admin xử lý trong hộp thư:
 * nhận việc (`assignee_id`), ghi chú, đổi trạng thái. Trạng thái đổi tự do giữa 4 giá trị (hộp thư nội bộ).
 */
@Entity({ name: 'contact_inquiries' })
@Index('idx_contact_inquiries_status_created_at', ['status', 'createdAt'])
@Check(
  'chk_contact_inquiries_status',
  sqlIn('status', CONTACT_INQUIRY_STATUSES),
)
@Check('chk_contact_inquiries_topic', sqlIn('topic', CONTACT_INQUIRY_TOPICS))
@Check(
  'chk_contact_inquiries_property_type',
  `"property_type" IS NULL OR ${sqlIn('property_type', CONTACT_INQUIRY_PROPERTY_TYPES)}`,
)
export class ContactInquiry {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_contact_inquiries',
  })
  id: string;

  @Column({ name: 'full_name', type: 'varchar', length: 100 })
  fullName: string;

  @Column({ name: 'email', type: 'varchar', length: 255 })
  email: string;

  @Column({ name: 'phone', type: 'varchar', length: 20, nullable: true })
  phone: string | null;

  @Column({ name: 'topic', type: 'varchar', length: 20 })
  topic: ContactInquiryTopic;

  @Column({
    name: 'property_type',
    type: 'varchar',
    length: 20,
    nullable: true,
  })
  propertyType: ContactInquiryPropertyType | null;

  @Column({ name: 'message', type: 'text' })
  message: string;

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'NEW' })
  status: ContactInquiryStatus;

  @Column({ name: 'assignee_id', type: 'uuid', nullable: true })
  assigneeId: string | null;

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({
    name: 'assignee_id',
    foreignKeyConstraintName: 'fk_contact_inquiries_assignee_id',
  })
  assignee?: Relation<User> | null;

  @Column({ name: 'staff_note', type: 'text', nullable: true })
  staffNote: string | null;

  @Column({ name: 'handled_at', type: 'timestamptz', nullable: true })
  handledAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  /** RESOLVED / SPAM → ghi `handled_at` (giữ mốc cũ nếu đổi giữa hai trạng thái này); mở lại → bỏ. */
  changeStatus(next: ContactInquiryStatus, now: Date): void {
    if (next === this.status) return;
    const wasHandled = HANDLED_STATUSES.includes(this.status);
    this.status = next;
    if (!HANDLED_STATUSES.includes(next)) {
      this.handledAt = null;
    } else if (!wasHandled || !this.handledAt) {
      this.handledAt = now;
    }
  }

  /** Gán người xử lý; yêu cầu còn NEW thì chuyển sang IN_PROGRESS. */
  assignTo(userId: string, now: Date): void {
    this.assigneeId = userId;
    this.assignee = undefined;
    if (this.status === 'NEW') this.changeStatus('IN_PROGRESS', now);
  }
}
