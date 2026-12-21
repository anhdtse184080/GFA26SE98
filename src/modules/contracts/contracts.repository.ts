import { Injectable } from '@nestjs/common';
import { In, LessThan, Not } from 'typeorm';
import { isUniqueViolation } from '../../database/postgres/unique-violation.js';
import { TransactionContext } from '../../database/transaction-context.js';
import { ContractSignature } from './entities/contract-signature.entity.js';
import { Contract, type ContractStatus } from './entities/contract.entity.js';
import {
  type MilestoneStageType,
  type MilestoneStatus,
  PaymentMilestone,
} from './entities/payment-milestone.entity.js';

/** Số dòng và tổng tiền (chuỗi NUMERIC) của một trạng thái. */
export interface StatusTotal {
  count: number;
  total: string;
}

export type NewContract = Pick<
  Contract,
  | 'projectId'
  | 'contractNo'
  | 'totalDesignFee'
  | 'maxRevisionsPerStage'
  | 'reviewWindowDays'
  | 'note'
  | 'createdById'
  | 'status'
  | 'esignStatus'
>;

export type NewSignature = Omit<
  ContractSignature,
  'id' | 'contract' | 'signer'
>;

export type NewMilestone = Pick<
  PaymentMilestone,
  'seqNo' | 'name' | 'stageType' | 'amount' | 'dueTrigger' | 'status'
>;

/** Kết quả tạo hợp đồng: bản ghi mới, hoặc constraint UNIQUE bị trùng. */
export type CreateContractResult =
  { contract: Contract } | { conflict: 'projectId' | 'contractNo' };

/**
 * `contracts` + `payment_milestones` + `contract_signatures` (bảng con ghi cùng hợp đồng).
 * Không có `delete` cho `contracts`, `contract_signatures`: hợp đồng kết thúc bằng `CANCELLED`/`COMPLETED`.
 */
@Injectable()
export class ContractsRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(Contract);
  }

  private get milestoneRepo() {
    return this.tx.manager.getRepository(PaymentMilestone);
  }

  private get signatureRepo() {
    return this.tx.manager.getRepository(ContractSignature);
  }

  /** Kèm `milestones` theo `seq_no` tăng dần và `signatures`. */
  findById(id: string): Promise<Contract | null> {
    return this.repo.findOne({
      where: { id },
      relations: { milestones: true, signatures: true },
      order: { milestones: { seqNo: 'ASC' } },
    });
  }

  /** Kèm `milestones` theo `seq_no` tăng dần và `signatures`. */
  findByProjectId(projectId: string): Promise<Contract | null> {
    return this.repo.findOne({
      where: { projectId },
      relations: { milestones: true, signatures: true },
      order: { milestones: { seqNo: 'ASC' } },
    });
  }

  /** Khóa dòng hợp đồng đến hết transaction; không kèm quan hệ. */
  findByIdForUpdate(id: string): Promise<Contract | null> {
    return this.repo.findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  existsByContractNo(contractNo: string): Promise<boolean> {
    return this.repo.exists({ where: { contractNo } });
  }

  /**
   * Tạo hợp đồng kèm lịch thanh toán. Trùng `project_id` / `contract_no` → `conflict`
   * (transaction hiện tại đã hỏng, service phải ném lỗi để rollback).
   */
  async create(
    contract: NewContract,
    milestones: readonly NewMilestone[],
  ): Promise<CreateContractResult> {
    try {
      const saved = await this.repo.save(this.repo.create(contract));
      await this.insertMilestones(saved.id, milestones);
      return { contract: saved };
    } catch (error) {
      if (isUniqueViolation(error, 'uq_contracts_project_id')) {
        return { conflict: 'projectId' };
      }
      if (isUniqueViolation(error, 'uq_contracts_contract_no')) {
        return { conflict: 'contractNo' };
      }
      throw error;
    }
  }

  /** Ghi điều khoản. `milestones` có mặt thì thay toàn bộ lịch thanh toán; `undefined` thì giữ nguyên. */
  async saveTerms(
    contract: Contract,
    milestones?: readonly NewMilestone[],
  ): Promise<void> {
    await this.repo.update(
      { id: contract.id },
      {
        totalDesignFee: contract.totalDesignFee,
        maxRevisionsPerStage: contract.maxRevisionsPerStage,
        reviewWindowDays: contract.reviewWindowDays,
        note: contract.note,
      },
    );
    if (milestones) {
      await this.milestoneRepo.delete({ contractId: contract.id });
      await this.insertMilestones(contract.id, milestones);
    }
  }

  async saveUnsignedFile(contract: Contract): Promise<void> {
    await this.repo.update(
      { id: contract.id },
      {
        unsignedFileKey: contract.unsignedFileKey,
        unsignedFileName: contract.unsignedFileName,
        unsignedFileHash: contract.unsignedFileHash,
      },
    );
  }

  /** Ghi các cột ký (gửi ký / rút / customer ký xong). */
  async saveEsign(contract: Contract): Promise<void> {
    await this.repo.update(
      { id: contract.id },
      {
        esignStatus: contract.esignStatus,
        esignSentAt: contract.esignSentAt,
        esignCompletedAt: contract.esignCompletedAt,
        signedFileKey: contract.signedFileKey,
        signedFileName: contract.signedFileName,
        signedFileHash: contract.signedFileHash,
        signedDate: contract.signedDate,
      },
    );
  }

  /** Ghi kích hoạt hợp đồng và trạng thái các đợt thanh toán đã đổi. */
  async saveActivation(
    contract: Contract,
    milestones: readonly PaymentMilestone[],
  ): Promise<void> {
    await this.repo.update(
      { id: contract.id },
      { status: contract.status, activatedAt: contract.activatedAt },
    );
    for (const m of milestones) {
      await this.milestoneRepo.update(
        { id: m.id },
        { status: m.status, invoicedAt: m.invoicedAt, dueDate: m.dueDate },
      );
    }
  }

  /** Đợt thanh toán kèm `contract`. */
  findMilestoneById(id: string): Promise<PaymentMilestone | null> {
    return this.milestoneRepo.findOne({
      where: { id },
      relations: { contract: true },
    });
  }

  /** Khóa dòng đợt thanh toán đến hết transaction; không kèm quan hệ. */
  findMilestoneByIdForUpdate(id: string): Promise<PaymentMilestone | null> {
    return this.milestoneRepo.findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /** Ghi trạng thái thanh toán của đợt. */
  async saveMilestonePayment(milestone: PaymentMilestone): Promise<void> {
    await this.milestoneRepo.update(
      { id: milestone.id },
      { status: milestone.status, paidAt: milestone.paidAt },
    );
  }

  /** Khóa đợt của một giai đoạn trong hợp đồng (mỗi `stage_type` tối đa 1 đợt); không kèm quan hệ. */
  findMilestoneByStageForUpdate(
    contractId: string,
    stageType: MilestoneStageType,
  ): Promise<PaymentMilestone | null> {
    return this.milestoneRepo.findOne({
      where: { contractId, stageType },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /** Ghi hạn duyệt, version được duyệt và phát hành của đợt. */
  async saveMilestoneReview(milestone: PaymentMilestone): Promise<void> {
    await this.milestoneRepo.update(
      { id: milestone.id },
      {
        reviewDeadline: milestone.reviewDeadline,
        approvedVersionId: milestone.approvedVersionId,
        approvedAt: milestone.approvedAt,
        autoApproved: milestone.autoApproved,
        status: milestone.status,
        invoicedAt: milestone.invoicedAt,
        dueDate: milestone.dueDate,
      },
    );
  }

  /** Ghi trạng thái đợt (job đánh dấu OVERDUE). */
  async saveMilestoneStatus(milestone: PaymentMilestone): Promise<void> {
    await this.milestoneRepo.update(
      { id: milestone.id },
      { status: milestone.status },
    );
  }

  /**
   * Đợt theo giai đoạn đang chờ khách duyệt đã quá hạn (job tự duyệt): PENDING, `review_deadline < now`,
   * hợp đồng ACTIVE, không phải đợt cọc. Kèm `contract`; hạn sớm trước.
   */
  findPendingPastReviewDeadline(now: Date): Promise<PaymentMilestone[]> {
    return this.milestoneRepo.find({
      where: {
        status: 'PENDING',
        stageType: In(['LAYOUT_2D', 'RENDER_3D', 'FINAL_PACKAGE']),
        reviewDeadline: LessThan(now),
        contract: { status: 'ACTIVE' },
      },
      relations: { contract: true },
      order: { reviewDeadline: 'ASC' },
    });
  }

  /** Đợt đã phát hành quá hạn trả (job OVERDUE): INVOICED, `due_date < today`; kèm `contract`. */
  findInvoicedPastDueDate(today: string): Promise<PaymentMilestone[]> {
    return this.milestoneRepo.find({
      where: {
        status: 'INVOICED',
        dueDate: LessThan(today),
        contract: { status: Not('CANCELLED') },
      },
      relations: { contract: true },
      order: { dueDate: 'ASC' },
    });
  }

  /** Ghi hợp đồng hoàn tất. */
  async saveCompletion(contract: Contract): Promise<void> {
    await this.repo.update(
      { id: contract.id },
      { status: contract.status, completedAt: contract.completedAt },
    );
  }

  /** Chỉ thêm mới. Trùng `contract_id` (đã có chữ ký) → `false`. */
  async insertSignature(signature: NewSignature): Promise<boolean> {
    try {
      await this.signatureRepo.insert(signature);
      return true;
    } catch (error) {
      if (isUniqueViolation(error, 'uq_contract_signatures_contract_id')) {
        return false;
      }
      throw error;
    }
  }

  private async insertMilestones(
    contractId: string,
    milestones: readonly NewMilestone[],
  ): Promise<void> {
    if (milestones.length === 0) return;
    await this.milestoneRepo.insert(
      milestones.map((m) => ({ ...m, contractId })),
    );
  }

  // ---------- thống kê (dashboard Admin) ----------

  /** Số hợp đồng và tổng `total_design_fee` theo trạng thái; trạng thái không có hợp đồng thì vắng mặt. */
  async sumDesignFeeByStatus(): Promise<
    Partial<Record<ContractStatus, StatusTotal>>
  > {
    const rows = await this.repo
      .createQueryBuilder('c')
      .select('c.status', 'key')
      .addSelect('COUNT(*)::int', 'count')
      .addSelect('SUM(c.totalDesignFee)::text', 'total')
      .groupBy('c.status')
      .getRawMany<{ key: ContractStatus; count: number; total: string }>();
    return Object.fromEntries(
      rows.map((r) => [r.key, { count: Number(r.count), total: r.total }]),
    );
  }

  /** Số đợt và tổng `amount` theo trạng thái; trạng thái không có đợt thì vắng mặt. */
  async sumMilestoneAmountByStatus(): Promise<
    Partial<Record<MilestoneStatus, StatusTotal>>
  > {
    const rows = await this.milestoneRepo
      .createQueryBuilder('m')
      .select('m.status', 'key')
      .addSelect('COUNT(*)::int', 'count')
      .addSelect('SUM(m.amount)::text', 'total')
      .groupBy('m.status')
      .getRawMany<{ key: MilestoneStatus; count: number; total: string }>();
    return Object.fromEntries(
      rows.map((r) => [r.key, { count: Number(r.count), total: r.total }]),
    );
  }
}
