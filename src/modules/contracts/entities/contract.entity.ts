import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { BusinessRuleError } from '../../../common/errors/index.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import { Project } from '../../projects/entities/project.entity.js';
import { User } from '../../users/entities/user.entity.js';
import { ContractSignature } from './contract-signature.entity.js';
import { PaymentMilestone } from './payment-milestone.entity.js';

export const CONTRACT_STATUSES = [
  'DRAFT',
  'ACTIVE',
  'COMPLETED',
  'CANCELLED',
] as const;
export type ContractStatus = (typeof CONTRACT_STATUSES)[number];

/** Chuyển trạng thái hợp lệ (DB_CONTEXT §4.3). `COMPLETED`, `CANCELLED` là trạng thái cuối. */
export const CONTRACT_STATUS_TRANSITIONS: Readonly<
  Record<ContractStatus, readonly ContractStatus[]>
> = {
  DRAFT: ['ACTIVE', 'CANCELLED'],
  ACTIVE: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

export const ESIGN_STATUSES = [
  'NOT_SENT',
  'AWAITING_CUSTOMER',
  'SIGNED',
] as const;
export type EsignStatus = (typeof ESIGN_STATUSES)[number];

/**
 * Luồng ký (độc lập với `status`): Staff gửi ký → customer ký; Staff rút lại khi customer chưa ký.
 * Đại diện công ty ký sẵn trên PDF ngoài hệ thống, không có bước công ty ký.
 */
export const ESIGN_STATUS_TRANSITIONS: Readonly<
  Record<EsignStatus, readonly EsignStatus[]>
> = {
  NOT_SENT: ['AWAITING_CUSTOMER'],
  AWAITING_CUSTOMER: ['SIGNED', 'NOT_SENT'],
  SIGNED: [],
};

/**
 * Hợp đồng thiết kế của dự án (1 dự án – tối đa 1 hợp đồng). Soạn ngoài hệ thống, ký trong hệ thống.
 * `unsigned_file_url` / `file_url` lưu **khóa** FileStorage, không phải URL công khai; tải qua `GET /contracts/:id/file`.
 * Điều khoản, lịch thanh toán, file chưa ký chỉ sửa khi `DRAFT` và `esign_status = NOT_SENT`.
 */
@Entity({ name: 'contracts' })
@Unique('uq_contracts_project_id', ['projectId'])
@Unique('uq_contracts_contract_no', ['contractNo'])
@Check('chk_contracts_status', sqlIn('status', CONTRACT_STATUSES))
@Check('chk_contracts_esign_status', sqlIn('esign_status', ESIGN_STATUSES))
@Check('chk_contracts_total_design_fee', '"total_design_fee" > 0')
@Check(
  'chk_contracts_max_revisions_per_stage',
  '"max_revisions_per_stage" >= 0',
)
@Check('chk_contracts_review_window_days', '"review_window_days" > 0')
export class Contract {
  @PrimaryGeneratedColumn('uuid', { primaryKeyConstraintName: 'pk_contracts' })
  id: string;

  @Column({ name: 'project_id', type: 'uuid' })
  projectId: string;

  @ManyToOne(() => Project, { nullable: false })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_contracts_project_id',
  })
  project?: Relation<Project>;

  /** Dạng `HD-YYMMDD-XXXX`, hệ thống sinh. */
  @Column({ name: 'contract_no', type: 'varchar', length: 30 })
  contractNo: string;

  /** VND, NUMERIC(15,2) → string; tính bằng decimal.js. */
  @Column({
    name: 'total_design_fee',
    type: 'numeric',
    precision: 15,
    scale: 2,
  })
  totalDesignFee: string;

  @Column({ name: 'max_revisions_per_stage', type: 'smallint' })
  maxRevisionsPerStage: number;

  @Column({ name: 'review_window_days', type: 'smallint' })
  reviewWindowDays: number;

  /** Khóa FileStorage của PDF chưa ký. Đổi qua `replaceUnsignedFile`. */
  @Column({
    name: 'unsigned_file_url',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  unsignedFileKey: string | null;

  @Column({
    name: 'unsigned_file_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  unsignedFileName: string | null;

  /** SHA-256 (hex) của PDF chưa ký. */
  @Column({
    name: 'unsigned_file_hash',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  unsignedFileHash: string | null;

  /** Khóa FileStorage của PDF đã ký (hệ thống sinh). */
  @Column({ name: 'file_url', type: 'varchar', length: 500, nullable: true })
  signedFileKey: string | null;

  @Column({ name: 'file_name', type: 'varchar', length: 255, nullable: true })
  signedFileName: string | null;

  /** SHA-256 (hex) của PDF đã ký, đối chiếu mỗi lần tải; null = ký trước v25. */
  @Column({
    name: 'signed_file_hash',
    type: 'varchar',
    length: 64,
    nullable: true,
  })
  signedFileHash: string | null;

  /** Ngày customer ký (giờ Việt Nam), `YYYY-MM-DD`. */
  @Column({ name: 'signed_date', type: 'date', nullable: true })
  signedDate: string | null;

  @Column({ name: 'status', type: 'varchar', length: 20 })
  status: ContractStatus;

  @Column({ name: 'note', type: 'text', nullable: true })
  note: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdById: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'created_by',
    foreignKeyConstraintName: 'fk_contracts_created_by',
  })
  createdBy?: Relation<User>;

  @Column({ name: 'activated_at', type: 'timestamptz', nullable: true })
  activatedAt: Date | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt: Date | null;

  @Column({ name: 'cancelled_at', type: 'timestamptz', nullable: true })
  cancelledAt: Date | null;

  @Column({ name: 'cancel_reason', type: 'text', nullable: true })
  cancelReason: string | null;

  @Column({
    name: 'esign_status',
    type: 'varchar',
    length: 20,
    default: 'NOT_SENT',
  })
  esignStatus: EsignStatus;

  @Column({ name: 'esign_sent_at', type: 'timestamptz', nullable: true })
  esignSentAt: Date | null;

  @Column({ name: 'esign_completed_at', type: 'timestamptz', nullable: true })
  esignCompletedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;

  /** Chỉ đọc. Ghi `payment_milestones` qua `ContractsRepository`. */
  @OneToMany(() => PaymentMilestone, (m) => m.contract)
  milestones?: Relation<PaymentMilestone>[];

  /** Chỉ đọc, tối đa 1 dòng (chữ ký customer). Ghi qua `ContractsRepository.insertSignature`. */
  @OneToMany(() => ContractSignature, (s) => s.contract)
  signatures?: Relation<ContractSignature>[];

  /** Điều khoản, lịch thanh toán, file chưa ký chỉ sửa khi DRAFT và chưa gửi ký. */
  isEditable(): boolean {
    return this.status === 'DRAFT' && this.esignStatus === 'NOT_SENT';
  }

  /** `undefined` = giữ nguyên, `null` = xóa (cột nullable). */
  updateTerms(patch: ContractTermsPatch): void {
    this.assertEditable();
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) Object.assign(this, { [key]: value });
    }
  }

  /** Gắn PDF chưa ký mới, trả khóa file cũ (để xóa sau khi commit). */
  replaceUnsignedFile(file: {
    key: string;
    name: string;
    hash: string;
  }): string | null {
    this.assertEditable();
    const previous = this.unsignedFileKey;
    this.unsignedFileKey = file.key;
    this.unsignedFileName = file.name;
    this.unsignedFileHash = file.hash;
    return previous;
  }

  /** Staff gửi ký: NOT_SENT → AWAITING_CUSTOMER. @throws BusinessRuleError `INVALID_ESIGN_STATUS_TRANSITION` */
  requestSigning(now: Date): void {
    this.assertDraft();
    this.transitionEsign('AWAITING_CUSTOMER');
    this.esignSentAt = now;
  }

  /** Staff rút yêu cầu ký khi customer chưa ký: AWAITING_CUSTOMER → NOT_SENT. */
  withdrawSigning(): void {
    this.assertDraft();
    if (this.esignStatus !== 'AWAITING_CUSTOMER') {
      throw this.invalidEsignTransition('NOT_SENT');
    }
    this.transitionEsign('NOT_SENT');
    this.esignSentAt = null;
  }

  /** Customer ký xong, gắn PDF đã ký do hệ thống sinh: AWAITING_CUSTOMER → SIGNED. */
  markSigned(file: {
    key: string;
    name: string;
    hash: string;
    signedDate: string;
    now: Date;
  }): void {
    this.assertDraft();
    this.transitionEsign('SIGNED');
    this.signedFileKey = file.key;
    this.signedFileName = file.name;
    this.signedFileHash = file.hash;
    this.signedDate = file.signedDate;
    this.esignCompletedAt = file.now;
  }

  /** Tự kích hoạt khi customer ký xong (cùng transaction ký): DRAFT → ACTIVE; chỉ khi đã ký và đã có PDF đã ký. */
  activate(now: Date): void {
    if (this.esignStatus !== 'SIGNED' || !this.signedFileKey) {
      throw new BusinessRuleError(
        'CONTRACT_NOT_SIGNED',
        'Hợp đồng chưa được customer ký',
        { esignStatus: this.esignStatus },
      );
    }
    this.transitionStatus('ACTIVE');
    this.activatedAt = now;
  }

  /** Đợt cuối (FINAL_PACKAGE) đã thanh toán, dự án hoàn tất: ACTIVE → COMPLETED. */
  complete(now: Date): void {
    this.transitionStatus('COMPLETED');
    this.completedAt = now;
  }

  /** @throws BusinessRuleError `CONTRACT_NOT_EDITABLE` */
  assertEditable(): void {
    if (!this.isEditable()) {
      throw new BusinessRuleError(
        'CONTRACT_NOT_EDITABLE',
        'Chỉ sửa được hợp đồng DRAFT chưa gửi ký',
        { status: this.status, esignStatus: this.esignStatus },
      );
    }
  }

  /** Gửi ký / rút / ký chỉ khi hợp đồng còn DRAFT. */
  private assertDraft(): void {
    if (this.status !== 'DRAFT') {
      throw new BusinessRuleError(
        'CONTRACT_NOT_DRAFT',
        'Chỉ thao tác ký được trên hợp đồng DRAFT',
        { status: this.status },
      );
    }
  }

  private transitionStatus(next: ContractStatus): void {
    if (!CONTRACT_STATUS_TRANSITIONS[this.status].includes(next)) {
      throw new BusinessRuleError(
        'INVALID_CONTRACT_STATUS_TRANSITION',
        `Không thể chuyển hợp đồng từ ${this.status} sang ${next}`,
        { from: this.status, to: next },
      );
    }
    this.status = next;
  }

  private transitionEsign(next: EsignStatus): void {
    if (!ESIGN_STATUS_TRANSITIONS[this.esignStatus].includes(next)) {
      throw this.invalidEsignTransition(next);
    }
    this.esignStatus = next;
  }

  private invalidEsignTransition(next: EsignStatus): BusinessRuleError {
    return new BusinessRuleError(
      'INVALID_ESIGN_STATUS_TRANSITION',
      `Không thể chuyển trạng thái ký từ ${this.esignStatus} sang ${next}`,
      { from: this.esignStatus, to: next },
    );
  }
}

export type ContractTermsPatch = Partial<
  Pick<
    Contract,
    'totalDesignFee' | 'maxRevisionsPerStage' | 'reviewWindowDays' | 'note'
  >
>;
