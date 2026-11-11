import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';
import { User } from '../../users/entities/user.entity.js';
import { Contract } from './contract.entity.js';

/**
 * Bằng chứng customer đã ký hợp đồng (mỗi hợp đồng tối đa 1 dòng). Chỉ thêm mới, không sửa, không xóa.
 * `signer_id` = `projects.customer_id`. Chữ ký công ty nằm sẵn trong file PDF, không có dòng ở bảng này.
 */
@Entity({ name: 'contract_signatures' })
@Unique('uq_contract_signatures_contract_id', ['contractId'])
@Index('idx_contract_signatures_signer_id', ['signerId'])
export class ContractSignature {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_contract_signatures',
  })
  id: string;

  @Column({ name: 'contract_id', type: 'uuid' })
  contractId: string;

  @ManyToOne(() => Contract, (c) => c.signatures, { nullable: false })
  @JoinColumn({
    name: 'contract_id',
    foreignKeyConstraintName: 'fk_contract_signatures_contract_id',
  })
  contract?: Relation<Contract>;

  @Column({ name: 'signer_id', type: 'uuid' })
  signerId: string;

  @ManyToOne(() => User, { nullable: false })
  @JoinColumn({
    name: 'signer_id',
    foreignKeyConstraintName: 'fk_contract_signatures_signer_id',
  })
  signer?: Relation<User>;

  @Column({ name: 'signer_name_snapshot', type: 'varchar', length: 150 })
  signerNameSnapshot: string;

  @Column({ name: 'signer_email_snapshot', type: 'varchar', length: 255 })
  signerEmailSnapshot: string;

  /** SHA-256 (hex) của PDF chưa ký tính lại tại thời điểm ký; bằng `contracts.unsigned_file_hash`. */
  @Column({ name: 'document_hash', type: 'varchar', length: 64 })
  documentHash: string;

  @Column({ name: 'ip_address', type: 'varchar', length: 45, nullable: true })
  ipAddress: string | null;

  @Column({ name: 'user_agent', type: 'varchar', length: 500, nullable: true })
  userAgent: string | null;

  @Column({ name: 'signed_at', type: 'timestamptz' })
  signedAt: Date;
}
