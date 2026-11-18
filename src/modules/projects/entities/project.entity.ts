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
  UpdateDateColumn,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { Apartment } from '../../apartments/entities/apartment.entity.js';
import { DesignStyle } from '../../design-styles/entities/design-style.entity.js';
import { DesignerProfile } from '../../users/entities/designer-profile.entity.js';
import { User } from '../../users/entities/user.entity.js';

export const PROJECT_STATUSES = [
  'DRAFT',
  'CONTRACT_PENDING',
  'REQUIREMENT_ANALYSIS',
  'IN_DESIGN',
  'PRODUCT_SELECTION',
  'QUOTING',
  'COMPLETED',
  'CANCELLED',
] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Chuyển trạng thái hợp lệ (DB_CONTEXT §4.2). `COMPLETED` và `CANCELLED` là trạng thái cuối. */
const PROJECT_STATUS_TRANSITIONS: Readonly<
  Record<ProjectStatus, readonly ProjectStatus[]>
> = {
  DRAFT: ['CONTRACT_PENDING', 'CANCELLED'],
  CONTRACT_PENDING: ['REQUIREMENT_ANALYSIS', 'CANCELLED'],
  REQUIREMENT_ANALYSIS: ['IN_DESIGN', 'CANCELLED'],
  IN_DESIGN: ['PRODUCT_SELECTION', 'CANCELLED'],
  PRODUCT_SELECTION: ['QUOTING', 'CANCELLED'],
  // QUOTING → PRODUCT_SELECTION: khách yêu cầu đổi báo giá, Lead đổi mẫu rồi khách duyệt lại.
  QUOTING: ['PRODUCT_SELECTION', 'COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

/**
 * Dự án thiết kế, do Staff tạo cho một customer (chọn theo email). `apartment_id` null đến khi customer xác nhận
 * kết quả khảo sát; sau đó `customer_id` = chủ căn hộ (`apartments.owner_id`) và căn không đổi.
 * `customer_id`, `staff_id`, `code`, hạn mức AI không đổi sau khi tạo.
 */
@Entity({ name: 'projects' })
@Unique('uq_projects_code', ['code'])
@Index('idx_projects_customer_id', ['customerId'])
@Index('idx_projects_staff_id', ['staffId'])
@Index('idx_projects_designer_id', ['designerId'])
@Index('idx_projects_apartment_id', ['apartmentId'])
@Check('chk_projects_status', sqlIn('status', PROJECT_STATUSES))
@Check('chk_projects_budget_min', '"budget_min" > 0')
@Check('chk_projects_budget_range', '"budget_min" <= "budget_max"')
@Check(
  'chk_projects_budget_tolerance_percent',
  '"budget_tolerance_percent" BETWEEN 0 AND 10',
)
@Check('chk_projects_ai_generation_limit', '"ai_generation_limit" >= 0')
@Check('chk_projects_ai_generation_used', '"ai_generation_used" >= 0')
export class Project {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'pk_projects' })
  id: string;

  /** Dạng `PRJ-YYMMDD-XXXX`. */
  @Column({ name: 'code', type: 'varchar', length: 30 })
  code: string;

  @Column({ name: 'customer_id', type: 'uuid' })
  customerId: string;

  /** Chỉ đọc (họ tên, email customer). */
  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'customer_id',
    foreignKeyConstraintName: 'fk_projects_customer_id',
  })
  customer?: Relation<User>;

  /** `null` = chưa có căn hộ: căn tạo khi customer xác nhận kết quả khảo sát hiện trạng (v12). */
  @Column({ name: 'apartment_id', type: 'uuid', nullable: true })
  apartmentId: string | null;

  @ManyToOne(() => Apartment, { nullable: true })
  @JoinColumn({
    name: 'apartment_id',
    foreignKeyConstraintName: 'fk_projects_apartment_id',
  })
  apartment?: Relation<Apartment> | null;

  @Column({ name: 'preferred_style_id', type: 'uuid', nullable: true })
  preferredStyleId: string | null;

  @ManyToOne(() => DesignStyle, { nullable: true })
  @JoinColumn({
    name: 'preferred_style_id',
    foreignKeyConstraintName: 'fk_projects_preferred_style_id',
  })
  preferredStyle?: Relation<DesignStyle> | null;

  @Column({ name: 'staff_id', type: 'uuid' })
  staffId: string;

  /** Chỉ đọc (họ tên Staff phụ trách). */
  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'staff_id',
    foreignKeyConstraintName: 'fk_projects_staff_id',
  })
  staff?: Relation<User>;

  @Column({ name: 'designer_id', type: 'uuid', nullable: true })
  designerId: string | null;

  @ManyToOne(() => DesignerProfile, { nullable: true })
  @JoinColumn({
    name: 'designer_id',
    referencedColumnName: 'userId',
    foreignKeyConstraintName: 'fk_projects_designer_id',
  })
  designer?: Relation<DesignerProfile> | null;

  @Column({
    name: 'designer_assigned_at',
    type: 'timestamptz',
    nullable: true,
  })
  designerAssignedAt: Date | null;

  @Column({ name: 'title', type: 'varchar', length: 255 })
  title: string;

  @Column({ name: 'description', type: 'text', nullable: true })
  description: string | null;

  @Column({ name: 'household_size', type: 'smallint', nullable: true })
  householdSize: number | null;

  /** VND, NUMERIC(15,2) → string; tính bằng decimal.js. */
  @Column({ name: 'budget_min', type: 'numeric', precision: 15, scale: 2 })
  budgetMin: string;

  @Column({ name: 'budget_max', type: 'numeric', precision: 15, scale: 2 })
  budgetMax: string;

  @Column({
    name: 'budget_tolerance_percent',
    type: 'numeric',
    precision: 5,
    scale: 2,
    default: 10,
  })
  budgetTolerancePercent: string;

  @Column({ name: 'ai_generation_limit', type: 'integer' })
  aiGenerationLimit: number;

  @Column({ name: 'ai_generation_used', type: 'integer', default: 0 })
  aiGenerationUsed: number;

  @Column({ name: 'status', type: 'varchar', length: 30 })
  status: ProjectStatus;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  /** @throws BusinessRuleError `PROJECT_CLOSED` (dự án COMPLETED / CANCELLED) */
  assertNotClosed(): void {
    if (this.status === 'COMPLETED' || this.status === 'CANCELLED') {
      throw new BusinessRuleError(
        'PROJECT_CLOSED',
        'Dự án đã kết thúc, không thay đổi được đội thiết kế và bản nháp',
        { status: this.status },
      );
    }
  }

  /** Staff / Admin chỉ đổi đội thiết kế khi dự án chưa kết thúc. @throws BusinessRuleError `INVALID_PROJECT_STATUS` */
  assertTeamEditable(): void {
    if (this.status === 'COMPLETED' || this.status === 'CANCELLED') {
      throw new BusinessRuleError(
        'INVALID_PROJECT_STATUS',
        'Dự án đã kết thúc, không thay đổi được đội thiết kế',
        { status: this.status },
      );
    }
  }

  /**
   * Căn hộ của dự án. Chỉ gọi ở giai đoạn đã có căn (hợp đồng, thiết kế: phải xác nhận khảo sát trước).
   * @throws BusinessRuleError `APARTMENT_NOT_SURVEYED`
   */
  requireApartmentId(): string {
    if (!this.apartmentId) {
      throw new BusinessRuleError(
        'APARTMENT_NOT_SURVEYED',
        'Dự án chưa có căn hộ: khách hàng chưa xác nhận kết quả khảo sát hiện trạng',
        { projectId: this.id },
      );
    }
    return this.apartmentId;
  }

  /**
   * Gắn căn hộ khi customer xác nhận kết quả khảo sát (chỉ khi DRAFT và chưa có căn).
   * @throws BusinessRuleError `PROJECT_NOT_EDITABLE` | `PROJECT_ALREADY_SURVEYED`
   */
  attachApartment(apartmentId: string): void {
    this.assertAwaitingSurvey();
    this.apartmentId = apartmentId;
    this.apartment = undefined;
  }

  /**
   * Dự án đang chờ khảo sát: DRAFT, chưa có căn.
   * @throws BusinessRuleError `PROJECT_NOT_EDITABLE` | `PROJECT_ALREADY_SURVEYED`
   */
  assertAwaitingSurvey(): void {
    if (this.status !== 'DRAFT') {
      throw new BusinessRuleError(
        'PROJECT_NOT_EDITABLE',
        'Chỉ khảo sát hiện trạng khi dự án đang ở trạng thái DRAFT',
        { status: this.status },
      );
    }
    if (this.apartmentId) {
      throw new BusinessRuleError(
        'PROJECT_ALREADY_SURVEYED',
        'Dự án đã có căn hộ (khảo sát đã được xác nhận)',
        { apartmentId: this.apartmentId },
      );
    }
  }

  /** `undefined` = giữ nguyên, `null` = xóa (cột nullable). Chỉ các field Staff được sửa khi DRAFT. */
  update(patch: ProjectPatch): void {
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) Object.assign(this, { [key]: value });
    }
    if (patch.preferredStyleId !== undefined) this.preferredStyle = undefined;
  }

  /** Staff giao Lead (quy tắc 3; service đã kiểm designer ACTIVE + `is_available`). Đổi Lead thì ghi lại thời điểm. */
  assignDesigner(designerId: string, at: Date): void {
    this.assertTeamEditable();
    this.designerId = designerId;
    this.designerAssignedAt = at;
    this.designer = undefined;
  }

  /**
   * REQUIREMENT_ANALYSIS → IN_DESIGN (Staff bắt đầu thiết kế sau khi khách đã ký và trả cọc).
   * TODO(ai): chuyển tự động khi có AI phân tích yêu cầu.
   */
  startDesign(): void {
    this.transitionTo('IN_DESIGN');
  }

  /** CONTRACT_PENDING → REQUIREMENT_ANALYSIS (hợp đồng ACTIVE và đợt DEPOSIT vừa PAID). */
  startRequirementAnalysis(): void {
    this.transitionTo('REQUIREMENT_ANALYSIS');
  }

  /** DRAFT → CONTRACT_PENDING (khi Staff tạo hợp đồng). */
  markContractPending(): void {
    this.transitionTo('CONTRACT_PENDING');
  }

  /** IN_DESIGN → PRODUCT_SELECTION (khách duyệt mặt bằng 2D, sang Core 4). */
  startProductSelection(): void {
    this.transitionTo('PRODUCT_SELECTION');
  }

  /** PRODUCT_SELECTION → QUOTING (khách duyệt sản phẩm, sang Core 5). */
  startQuoting(): void {
    this.transitionTo('QUOTING');
  }

  /** QUOTING → PRODUCT_SELECTION (khách yêu cầu đổi báo giá). */
  reopenProductSelection(): void {
    this.transitionTo('PRODUCT_SELECTION');
  }

  /** QUOTING → COMPLETED (báo giá ACCEPTED và đợt cuối FINAL_PACKAGE đã thanh toán, quy tắc 13). */
  complete(now: Date): void {
    this.transitionTo('COMPLETED');
    this.completedAt = now;
  }

  private transitionTo(next: ProjectStatus): void {
    if (!PROJECT_STATUS_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_PROJECT_STATUS_TRANSITION',
        `Không thể chuyển dự án từ ${this.status} sang ${next}`,
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }
}

export type ProjectPatch = Partial<
  Pick<
    Project,
    | 'title'
    | 'description'
    | 'householdSize'
    | 'preferredStyleId'
    | 'budgetMin'
    | 'budgetMax'
    | 'budgetTolerancePercent'
  >
>;
