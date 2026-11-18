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
  UpdateDateColumn,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import {
  Apartment,
  PROPERTY_TYPES,
  type PropertyType,
} from '../../apartments/entities/apartment.entity.js';
import { Project } from '../../projects/entities/project.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { SiteSurveyFloor } from './site-survey-floor.entity.js';

export const SITE_SURVEY_STATUSES = [
  'REQUESTED',
  'SCHEDULED',
  'SUBMITTED',
  'CONFIRMED',
  'REJECTED',
  'CANCELLED',
] as const;
export type SiteSurveyStatus = (typeof SITE_SURVEY_STATUSES)[number];

/**
 * Chuyển trạng thái hợp lệ. REQUESTED → REQUESTED / SCHEDULED → REQUESTED: khách dời lịch (gửi khung giờ mới);
 * SCHEDULED → SCHEDULED: Lead dời giờ; REJECTED → SUBMITTED: Lead sửa và nộp lại. CONFIRMED, CANCELLED là trạng thái cuối.
 */
const SITE_SURVEY_STATUS_TRANSITIONS: Readonly<
  Record<SiteSurveyStatus, readonly SiteSurveyStatus[]>
> = {
  REQUESTED: ['REQUESTED', 'SCHEDULED', 'CANCELLED'],
  SCHEDULED: ['REQUESTED', 'SCHEDULED', 'SUBMITTED', 'CANCELLED'],
  SUBMITTED: ['CONFIRMED', 'REJECTED'],
  REJECTED: ['SUBMITTED'],
  CONFIRMED: [],
  CANCELLED: [],
};

/** Khung giờ customer đề xuất (JSONB `proposed_slots`), ISO 8601. */
export interface ProposedSlot {
  startAt: string;
  endAt: string;
}

/** Thông tin căn: customer nhập sơ bộ khi đặt lịch, Lead sửa khi khảo sát. */
export type SurveyLocation = Pick<
  SiteSurvey,
  'propertyType' | 'buildingName' | 'address' | 'tower' | 'unitNo' | 'floorNo'
>;

/** Kết quả đo chung của căn (Lead ghi; số đo từng tầng ở `site_survey_floors`). */
export type SurveyMeasurement = SurveyLocation &
  Pick<
    SiteSurvey,
    'layoutCode' | 'bedroomCount' | 'bathroomCount' | 'leadNote'
  >;

/**
 * Lượt khảo sát hiện trạng của dự án (DB_CONTEXT v12): customer đặt lịch → Lead chốt giờ, đến đo + chụp ảnh, nộp kết quả
 * → customer xác nhận (tạo / cập nhật căn hộ, gắn vào dự án) hoặc từ chối kèm lý do. Lượt CANCELLED giữ làm lịch sử;
 * mỗi dự án tối đa một lượt đang hiệu lực.
 */
@Entity({ name: 'site_surveys' })
@Index('idx_site_surveys_project_id', ['projectId'])
@Index('uq_site_surveys_project_id_active', ['projectId'], {
  unique: true,
  where: `"status" <> 'CANCELLED'`,
})
@Check('chk_site_surveys_status', sqlIn('status', SITE_SURVEY_STATUSES))
@Check('chk_site_surveys_property_type', sqlIn('property_type', PROPERTY_TYPES))
@Check('chk_site_surveys_bedroom_count', '"bedroom_count" >= 0')
@Check('chk_site_surveys_bathroom_count', '"bathroom_count" >= 0')
@Check('chk_site_surveys_measured_total_area', '"measured_total_area" > 0')
export class SiteSurvey {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_site_surveys',
  })
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { nullable: false })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_site_surveys_project_id',
  })
  project?: Relation<Project>;

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedById: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'requested_by',
    foreignKeyConstraintName: 'fk_site_surveys_requested_by',
  })
  requestedBy?: Relation<User>;

  @Column({ name: 'status', type: 'varchar', length: 20, default: 'REQUESTED' })
  status: SiteSurveyStatus;

  @Column({ name: 'proposed_slots', type: 'jsonb' })
  proposedSlots: ProposedSlot[];

  @Column({
    name: 'customer_note',
    type: 'varchar',
    length: 1000,
    nullable: true,
  })
  customerNote: string | null;

  /** Lịch Lead chốt: giờ bắt đầu. */
  @Column({ name: 'scheduled_at', type: 'timestamptz', nullable: true })
  scheduledAt: Date | null;

  /** Lịch Lead chốt: giờ kết thúc (cùng có / không với `scheduledAt`). */
  @Column({ name: 'scheduled_end_at', type: 'timestamptz', nullable: true })
  scheduledEndAt: Date | null;

  @Column({ name: 'scheduled_by', type: 'uuid', nullable: true })
  scheduledById: string | null;

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({
    name: 'scheduled_by',
    foreignKeyConstraintName: 'fk_site_surveys_scheduled_by',
  })
  scheduledBy?: Relation<User> | null;

  @Column({
    name: 'property_type',
    type: 'varchar',
    length: 20,
    default: 'APARTMENT',
  })
  propertyType: PropertyType;

  @Column({ name: 'building_name', type: 'varchar', length: 200 })
  buildingName: string;

  @Column({ name: 'address', type: 'varchar', length: 500 })
  address: string;

  @Column({ name: 'tower', type: 'varchar', length: 50, nullable: true })
  tower: string | null;

  @Column({ name: 'unit_no', type: 'varchar', length: 50 })
  unitNo: string;

  @Column({ name: 'floor_no', type: 'smallint', nullable: true })
  floorNo: number | null;

  @Column({ name: 'layout_code', type: 'varchar', length: 50, nullable: true })
  layoutCode: string | null;

  @Column({ name: 'bedroom_count', type: 'smallint', nullable: true })
  bedroomCount: number | null;

  @Column({ name: 'bathroom_count', type: 'smallint', nullable: true })
  bathroomCount: number | null;

  /** Tổng diện tích đo các tầng (m²), tính lúc Lead nộp; NUMERIC(8,2) → string. */
  @Column({
    name: 'measured_total_area',
    type: 'numeric',
    precision: 8,
    scale: 2,
    nullable: true,
  })
  measuredTotalArea: string | null;

  @Column({ name: 'lead_note', type: 'varchar', length: 2000, nullable: true })
  leadNote: string | null;

  @Column({
    name: 'rejection_reason',
    type: 'varchar',
    length: 1000,
    nullable: true,
  })
  rejectionReason: string | null;

  @Column({
    name: 'cancel_reason',
    type: 'varchar',
    length: 1000,
    nullable: true,
  })
  cancelReason: string | null;

  @Column({ name: 'cancelled_by', type: 'uuid', nullable: true })
  cancelledById: string | null;

  @ManyToOne(() => User, { nullable: true })
  @JoinColumn({
    name: 'cancelled_by',
    foreignKeyConstraintName: 'fk_site_surveys_cancelled_by',
  })
  cancelledBy?: Relation<User> | null;

  /** Căn hộ tạo / cập nhật khi customer xác nhận. */
  @Column({ name: 'apartment_id', type: 'uuid', nullable: true })
  apartmentId: string | null;

  @ManyToOne(() => Apartment, { nullable: true })
  @JoinColumn({
    name: 'apartment_id',
    foreignKeyConstraintName: 'fk_site_surveys_apartment_id',
  })
  apartment?: Relation<Apartment> | null;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt: Date | null;

  @Column({ name: 'confirmed_at', type: 'timestamptz', nullable: true })
  confirmedAt: Date | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  /** Xếp theo `level`. */
  @OneToMany(() => SiteSurveyFloor, (floor) => floor.survey)
  floors?: Relation<SiteSurveyFloor[]>;

  /** Khách đổi khung giờ đề xuất: về REQUESTED, bỏ giờ Lead đã chốt. */
  propose(slots: ProposedSlot[]): void {
    this.transitionTo('REQUESTED');
    this.proposedSlots = slots;
    this.scheduledAt = null;
    this.scheduledEndAt = null;
    this.scheduledById = null;
  }

  /** Khách sửa địa chỉ / thông tin sơ bộ trước buổi khảo sát (REQUESTED | SCHEDULED). */
  updateLocation(
    location: Partial<SurveyLocation>,
    note?: string | null,
  ): void {
    this.assertStatusIn(['REQUESTED', 'SCHEDULED']);
    for (const [key, value] of Object.entries(location)) {
      if (value !== undefined) Object.assign(this, { [key]: value });
    }
    if (note !== undefined) this.customerNote = note;
  }

  /** Lead chốt (hoặc dời) giờ khảo sát; `proposedSlots` (khung khách đăng ký) giữ nguyên. */
  schedule(slot: ProposedSlot, by: string): void {
    this.transitionTo('SCHEDULED');
    this.scheduledAt = new Date(slot.startAt);
    this.scheduledEndAt = new Date(slot.endAt);
    this.scheduledById = by;
  }

  cancel(by: string, reason: string, at: Date): void {
    this.transitionTo('CANCELLED');
    this.cancelledById = by;
    this.cancelReason = reason;
    this.cancelledAt = at;
  }

  /** Lead ghi số đo chung (đã đến nhà: SCHEDULED, hoặc sửa sau khi khách từ chối: REJECTED). */
  recordMeasurement(measurement: SurveyMeasurement): void {
    this.assertMeasurementEditable();
    Object.assign(this, measurement);
  }

  /** @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION` */
  assertMeasurementEditable(): void {
    this.assertStatusIn(['SCHEDULED', 'REJECTED']);
  }

  submit(totalArea: string, at: Date): void {
    this.transitionTo('SUBMITTED');
    this.measuredTotalArea = totalArea;
    this.submittedAt = at;
    this.rejectionReason = null;
  }

  confirm(apartmentId: string, at: Date): void {
    this.transitionTo('CONFIRMED');
    this.apartmentId = apartmentId;
    this.confirmedAt = at;
  }

  reject(reason: string): void {
    this.transitionTo('REJECTED');
    this.rejectionReason = reason;
  }

  /** @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION` */
  assertStatusIn(allowed: readonly SiteSurveyStatus[]): void {
    if (!allowed.includes(this.status)) {
      throw new BusinessRuleError(
        'INVALID_SITE_SURVEY_STATUS_TRANSITION',
        `Không thực hiện được thao tác khi khảo sát đang ở trạng thái ${this.status}`,
        { status: this.status, allowed },
      );
    }
  }

  private transitionTo(next: SiteSurveyStatus): void {
    if (!SITE_SURVEY_STATUS_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_SITE_SURVEY_STATUS_TRANSITION',
        `Không thể chuyển khảo sát từ ${this.status} sang ${next}`,
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }
}
