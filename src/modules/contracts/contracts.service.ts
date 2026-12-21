import { createHash, randomInt } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../common/errors/index.js';
import {
  formatVnd,
  type MailContent,
} from '../../common/mail-templates/mail-layout.js';
import {
  autoApprovalBlockedEmail,
  paymentOverdueEmail,
  stageReviewEmail,
} from '../../common/mail-templates/payment-milestone.template.js';
import { paymentRequestEmail } from '../../common/mail-templates/payment-request.template.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  CONTRACT_PDF_RENDERER,
  type ContractPdfRenderer,
  CUSTOMER_SIGNATURE_MARKER,
} from '../../common/ports/contract-pdf-renderer.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import type { UploadedFileData } from '../../common/upload/single-file-upload.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import {
  ContractsRepository,
  type NewMilestone,
} from './contracts.repository.js';
import type {
  Contract,
  ContractTermsPatch,
} from './entities/contract.entity.js';
import type {
  MilestoneDueTrigger,
  MilestoneStageType,
  PaymentMilestone,
} from './entities/payment-milestone.entity.js';

export interface MilestoneInput {
  seqNo: number;
  name: string;
  stageType: MilestoneStageType;
  /** Chuỗi thập phân > 0, DTO đã kiểm tra định dạng. */
  amount: string;
  dueTrigger: MilestoneDueTrigger;
}

export interface CreateContractInput {
  totalDesignFee: string;
  maxRevisionsPerStage: number;
  reviewWindowDays: number;
  note: string | null;
  milestones: MilestoneInput[];
}

/** `undefined` = giữ nguyên. `milestones` có mặt thì thay toàn bộ lịch thanh toán. */
export type UpdateContractInput = ContractTermsPatch & {
  milestones?: MilestoneInput[];
};

/** Đợt thanh toán kèm hợp đồng và dự án (module payments dùng). */
export interface MilestoneContext {
  milestone: PaymentMilestone;
  contract: Contract;
  project: Project;
}

/** Đợt của một giai đoạn kèm hợp đồng (designs, quotations dùng). */
export interface StageMilestone {
  milestone: PaymentMilestone;
  contract: Contract;
}

/** Kết quả ghi hạn duyệt khi nộp bản: `started = false` khi đợt đã phát hành (không ghi hạn). */
export interface StageReview extends StageMilestone {
  started: boolean;
}

/** Tên giai đoạn để hiển thị trong email. */
const STAGE_LABELS: Readonly<Record<MilestoneStageType, string>> = {
  DEPOSIT: 'đặt cọc',
  LAYOUT_2D: 'mặt bằng 2D',
  RENDER_3D: 'chọn sản phẩm 3D',
  FINAL_PACKAGE: 'hồ sơ bàn giao',
};

/** Điều khoản hợp đồng module khác cần (designs: giới hạn sửa; quotations: phí thiết kế). */
export interface ContractTerms {
  /** NUMERIC(15,2) dạng string. */
  totalDesignFee: string;
  maxRevisionsPerStage: number;
}

/** File tải về: nội dung + metadata để controller dựng response. */
export interface ContractFile {
  data: Buffer;
  fileName: string;
}

export const MAX_CONTRACT_PDF_BYTES = 20 * 1024 * 1024;

const PDF_SIGNATURE = Buffer.from('%PDF-', 'ascii');
const CONTRACT_NO_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CONTRACT_NO_SUFFIX_LENGTH = 4;
const CONTRACT_NO_MAX_ATTEMPTS = 3;
/** Giờ Việt Nam (UTC+7) để số hợp đồng theo ngày địa phương. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const MAX_FILE_NAME_LENGTH = 255;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Dùng cả ở interceptor upload (multer chặn file vượt giới hạn). */
export function invalidPdfFile(
  message = 'Hợp đồng phải là file PDF đọc được, không mã hóa, tối đa 20 MB',
): BusinessRuleError {
  return new BusinessRuleError('INVALID_PDF_FILE', message, {
    allowedTypes: ['application/pdf'],
    maxBytes: MAX_CONTRACT_PDF_BYTES,
  });
}

/**
 * Hợp đồng thiết kế – phần soạn (luồng ký + tự kích hoạt ở `ContractSigningService`) (DB_CONTEXT §4.3, §4.4, §6 quy tắc 4):
 * - Staff phụ trách tạo hợp đồng `DRAFT` kèm lịch thanh toán (dự án → `CONTRACT_PENDING`), sửa điều khoản,
 *   upload PDF chưa ký; chỉ khi `DRAFT` và `esign_status = NOT_SENT`.
 * - Ai xem được dự án thì xem được hợp đồng; riêng Customer chỉ thấy sau khi Staff gửi ký.
 * - File PDF: DB chỉ lưu khóa trên FileStorage; tải qua API có kiểm tra quyền.
 */
@Injectable()
export class ContractsService {
  private readonly logger = new Logger(ContractsService.name);
  private readonly paymentDueDays: number;

  constructor(
    private readonly contracts: ContractsRepository,
    private readonly projects: ProjectsService,
    private readonly users: UsersService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(CONTRACT_PDF_RENDERER) private readonly pdf: ContractPdfRenderer,
    @Inject(MAILER) private readonly mailer: Mailer,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.paymentDueDays = config.get('PAYMENT_DUE_DAYS', { infer: true });
  }

  // ---------- Đọc ----------

  /** @throws NotFoundError `PROJECT_NOT_FOUND` | `CONTRACT_NOT_FOUND` */
  async getByProject(projectId: string, actor: AuthUser): Promise<Contract> {
    await this.projects.getAccessibleProject(projectId, actor);
    const contract = await this.contracts.findByProjectId(projectId);
    if (!contract || !this.isVisibleTo(contract, actor)) {
      throw this.contractNotFound({ projectId });
    }
    return contract;
  }

  /**
   * Điều khoản dùng cho nghiệp vụ khác (giới hạn sửa, phí thiết kế trong báo giá), không kiểm tra quyền.
   * Dự án chưa có hợp đồng hoặc hợp đồng đã hủy → `null`.
   */
  async findTermsByProject(projectId: string): Promise<ContractTerms | null> {
    const contract = await this.contracts.findByProjectId(projectId);
    if (!contract || contract.status === 'CANCELLED') return null;
    return {
      totalDesignFee: contract.totalDesignFee,
      maxRevisionsPerStage: contract.maxRevisionsPerStage,
    };
  }

  /** @throws NotFoundError `CONTRACT_NOT_FOUND` */
  getById(id: string, actor: AuthUser): Promise<Contract> {
    return this.getViewableContract(id, actor);
  }

  /**
   * File đã ký nếu có, chưa có thì file chưa ký.
   * File đã ký được đối chiếu với `signed_file_hash` trước khi trả (hợp đồng ký trước v25 không có hash → bỏ qua).
   * @throws NotFoundError `CONTRACT_NOT_FOUND` | `CONTRACT_FILE_NOT_FOUND`
   * @throws BusinessRuleError `CONTRACT_FILE_TAMPERED`
   */
  async downloadFile(id: string, actor: AuthUser): Promise<ContractFile> {
    const contract = await this.getViewableContract(id, actor);
    const signed = contract.signedFileKey !== null;
    const key = contract.signedFileKey ?? contract.unsignedFileKey;
    const data = key ? await this.storage.read(key) : null;
    if (!data) {
      throw new NotFoundError(
        'CONTRACT_FILE_NOT_FOUND',
        'Hợp đồng chưa có file',
        { contractId: id },
      );
    }
    if (
      signed &&
      contract.signedFileHash &&
      createHash('sha256').update(data).digest('hex') !==
        contract.signedFileHash
    ) {
      this.logger.error(
        `File đã ký của hợp đồng ${id} không khớp SHA-256 lưu lúc ký`,
      );
      throw new BusinessRuleError(
        'CONTRACT_FILE_TAMPERED',
        'File hợp đồng đã ký trong hệ thống không còn nguyên bản, vui lòng liên hệ quản trị viên',
        { contractId: id },
      );
    }
    return {
      data,
      fileName: `${contract.contractNo}${signed ? '-signed' : ''}.pdf`,
    };
  }

  // ---------- Ghi ----------

  /**
   * Staff phụ trách tạo hợp đồng `DRAFT` kèm lịch thanh toán; dự án DRAFT → CONTRACT_PENDING (cùng transaction).
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   * @throws ConflictError `CONTRACT_ALREADY_EXISTS` | `CONTRACT_NO_GENERATION_FAILED`
   * @throws BusinessRuleError `INVALID_MILESTONES` | `MILESTONE_TOTAL_MISMATCH` | `INVALID_PROJECT_STATUS_TRANSITION`
   */
  async create(
    projectId: string,
    actor: AuthUser,
    input: CreateContractInput,
  ): Promise<Contract> {
    const project = await this.projects.getManagedProject(projectId, actor);
    if (await this.contracts.findByProjectId(project.id)) {
      throw this.contractAlreadyExists(project.id);
    }
    if (!project.apartmentId) {
      throw new BusinessRuleError(
        'SITE_SURVEY_NOT_CONFIRMED',
        'Khách hàng chưa xác nhận kết quả khảo sát hiện trạng, chưa tạo được hợp đồng',
        { projectId: project.id },
      );
    }
    this.assertValidMilestones(input.totalDesignFee, input.milestones);

    for (let attempt = 0; attempt < CONTRACT_NO_MAX_ATTEMPTS; attempt++) {
      const contractNo = this.generateContractNo();
      if (await this.contracts.existsByContractNo(contractNo)) continue;

      const id = await this.uow.run(async () => {
        await this.projects.markContractPending(project.id);
        const result = await this.contracts.create(
          {
            projectId: project.id,
            contractNo,
            totalDesignFee: input.totalDesignFee,
            maxRevisionsPerStage: input.maxRevisionsPerStage,
            reviewWindowDays: input.reviewWindowDays,
            note: input.note,
            createdById: actor.id,
            status: 'DRAFT',
            esignStatus: 'NOT_SENT',
          },
          this.toNewMilestones(input.milestones),
        );
        if ('contract' in result) return result.contract.id;
        throw result.conflict === 'projectId'
          ? this.contractAlreadyExists(project.id)
          : this.contractNoGenerationFailed();
      });
      return this.getContractOrThrow(id);
    }
    throw this.contractNoGenerationFailed();
  }

  /**
   * Sửa điều khoản / thay toàn bộ lịch thanh toán; chỉ khi DRAFT và chưa gửi ký.
   * Tổng các đợt phải bằng phí thiết kế sau khi gộp thay đổi.
   * @throws NotFoundError `CONTRACT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `CONTRACT_NOT_EDITABLE` | `INVALID_MILESTONES` | `MILESTONE_TOTAL_MISMATCH`
   */
  async update(
    id: string,
    actor: AuthUser,
    input: UpdateContractInput,
  ): Promise<Contract> {
    await this.getManagedContract(id, actor);
    const { milestones, ...terms } = input;

    await this.uow.run(async () => {
      const contract = await this.contracts.findByIdForUpdate(id);
      if (!contract) throw this.contractNotFound({ contractId: id });
      contract.updateTerms(terms);
      const current = await this.getContractOrThrow(id);
      this.assertValidMilestones(
        contract.totalDesignFee,
        milestones ?? current.milestones ?? [],
      );
      await this.contracts.saveTerms(
        contract,
        milestones && this.toNewMilestones(milestones),
      );
    });
    return this.getContractOrThrow(id);
  }

  /**
   * Thay PDF chưa ký: kiểm tra định dạng (magic bytes + pdf-lib), lưu SHA-256; chỉ khi DRAFT và chưa gửi ký.
   * @throws NotFoundError `CONTRACT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `CONTRACT_NOT_EDITABLE` | `INVALID_PDF_FILE` | `CONTRACT_SIGNATURE_SLOT_MISSING`
   */
  async uploadUnsignedFile(
    id: string,
    actor: AuthUser,
    file: UploadedFileData,
  ): Promise<Contract> {
    const current = await this.getManagedContract(id, actor);
    current.assertEditable();
    if (!(await this.isValidPdf(file.buffer))) throw invalidPdfFile();
    await this.assertHasSignatureSlot(file.buffer);

    const key = `contracts/${id}/unsigned-${this.clock.now().getTime()}.pdf`;
    const upload = {
      key,
      name: this.normalizeFileName(file.originalname),
      hash: createHash('sha256').update(file.buffer).digest('hex'),
    };
    // Lưu file ngoài transaction → ghi khóa vào DB → commit xong mới xóa file cũ (ARCHITECTURE §5).
    await this.storage.save(key, file.buffer, 'application/pdf');

    let previousKey: string | null;
    try {
      previousKey = await this.uow.run(async () => {
        const contract = await this.contracts.findByIdForUpdate(id);
        if (!contract) throw this.contractNotFound({ contractId: id });
        const previous = contract.replaceUnsignedFile(upload);
        await this.contracts.saveUnsignedFile(contract);
        return previous;
      });
    } catch (error) {
      await this.deleteFileQuietly(key);
      throw error;
    }

    if (previousKey && previousKey !== key) {
      await this.deleteFileQuietly(previousKey);
    }
    return this.getContractOrThrow(id);
  }

  // ---------- Dùng chung với ContractSigningService ----------

  /**
   * PDF phải có chỗ ký của khách, nếu không thì ký xong ô ký vẫn trống.
   * @throws BusinessRuleError `CONTRACT_SIGNATURE_SLOT_MISSING`
   */
  async assertHasSignatureSlot(pdf: Buffer): Promise<void> {
    if ((await this.pdf.countSignatureSlots(pdf)) > 0) return;
    throw new BusinessRuleError(
      'CONTRACT_SIGNATURE_SLOT_MISSING',
      `Không tìm thấy chỗ ký của khách (${CUSTOMER_SIGNATURE_MARKER}) trong file PDF. ` +
        'Hãy soạn từ file Word mẫu rồi xuất PDF, không dùng bản scan',
      { marker: CUSTOMER_SIGNATURE_MARKER },
    );
  }

  /** Người không xem được dự án / Customer khi chưa gửi ký → 404 (không lộ hợp đồng tồn tại). */
  async getViewableContract(id: string, actor: AuthUser): Promise<Contract> {
    const contract = await this.getContractOrThrow(id);
    try {
      await this.projects.getAccessibleProject(contract.projectId, actor);
    } catch (error) {
      if (error instanceof NotFoundError) {
        throw this.contractNotFound({ contractId: id });
      }
      throw error;
    }
    if (!this.isVisibleTo(contract, actor)) {
      throw this.contractNotFound({ contractId: id });
    }
    return contract;
  }

  /** Staff phụ trách dự án của hợp đồng; không xem được dự án → 404, xem được nhưng không phụ trách → 403. */
  async getManagedContract(id: string, actor: AuthUser): Promise<Contract> {
    const contract = await this.getContractOrThrow(id);
    try {
      await this.projects.getManagedProject(contract.projectId, actor);
    } catch (error) {
      if (error instanceof NotFoundError) {
        throw this.contractNotFound({ contractId: id });
      }
      throw error;
    }
    return contract;
  }

  /** Kèm `milestones`, `signatures`. @throws NotFoundError `CONTRACT_NOT_FOUND` */
  async getContractOrThrow(id: string): Promise<Contract> {
    const contract = await this.contracts.findById(id);
    if (!contract) throw this.contractNotFound({ contractId: id });
    return contract;
  }

  /**
   * Lịch thanh toán (DB_CONTEXT §4.4): `seqNo` liên tiếp từ 1; mỗi `stageType` tối đa 1 đợt;
   * đúng 1 DEPOSIT ở đợt 1, phát hành khi kích hoạt hợp đồng; các đợt khác phát hành khi duyệt giai đoạn;
   * tổng `amount` = `totalDesignFee`.
   * @throws BusinessRuleError `INVALID_MILESTONES` | `MILESTONE_TOTAL_MISMATCH`
   */
  assertValidMilestones(
    totalDesignFee: string,
    milestones: readonly Pick<
      MilestoneInput,
      'seqNo' | 'stageType' | 'amount' | 'dueTrigger'
    >[],
  ): void {
    const invalid = (message: string) =>
      new BusinessRuleError('INVALID_MILESTONES', message);
    if (milestones.length === 0) {
      throw invalid('Lịch thanh toán phải có ít nhất một đợt');
    }
    const sorted = [...milestones].sort((a, b) => a.seqNo - b.seqNo);
    sorted.forEach((m, index) => {
      if (m.seqNo !== index + 1) {
        throw invalid('seqNo phải liên tiếp từ 1, không trùng');
      }
    });
    const stageTypes = new Set(milestones.map((m) => m.stageType));
    if (stageTypes.size !== milestones.length) {
      throw invalid('Mỗi loại giai đoạn (stageType) chỉ có tối đa một đợt');
    }
    for (const m of sorted) {
      const isDeposit = m.stageType === 'DEPOSIT';
      if (isDeposit !== (m.seqNo === 1)) {
        throw invalid('Đợt 1 phải là DEPOSIT và chỉ có một đợt DEPOSIT');
      }
      const expected = isDeposit ? 'ON_CONTRACT_ACTIVE' : 'ON_STAGE_APPROVED';
      if (m.dueTrigger !== expected) {
        throw invalid(
          `Đợt ${m.seqNo} (${m.stageType}) phải có dueTrigger ${expected}`,
        );
      }
    }

    const total = milestones.reduce(
      (sum, m) => sum.plus(m.amount),
      new Decimal(0),
    );
    if (!total.equals(totalDesignFee)) {
      throw new BusinessRuleError(
        'MILESTONE_TOTAL_MISMATCH',
        'Tổng số tiền các đợt phải bằng phí thiết kế',
        {
          totalDesignFee: new Decimal(totalDesignFee).toFixed(2),
          milestonesTotal: total.toFixed(2),
        },
      );
    }
  }

  // ---------- Dùng chung với module payments ----------

  /**
   * Đợt customer của dự án được thanh toán: hợp đồng ACTIVE, đợt INVOICED | OVERDUE.
   * Không phải customer của dự án → 404 (không lộ đợt tồn tại).
   * @throws NotFoundError `MILESTONE_NOT_FOUND`
   * @throws BusinessRuleError `MILESTONE_NOT_PAYABLE`
   */
  async getPayableMilestone(
    milestoneId: string,
    actor: AuthUser,
  ): Promise<MilestoneContext> {
    const context = await this.getViewableMilestone(milestoneId, actor);
    const { milestone, contract, project } = context;
    if (actor.role !== 'CUSTOMER' || project.customerId !== actor.id) {
      throw this.milestoneNotFound(milestoneId);
    }
    if (contract.status !== 'ACTIVE' || !milestone.isPayable()) {
      throw new BusinessRuleError(
        'MILESTONE_NOT_PAYABLE',
        'Đợt thanh toán chưa được phát hành hoặc đã thanh toán',
        {
          milestoneId,
          milestoneStatus: milestone.status,
          contractStatus: contract.status,
        },
      );
    }
    return context;
  }

  /**
   * Đợt thanh toán actor xem được (theo quyền xem hợp đồng / dự án).
   * @throws NotFoundError `MILESTONE_NOT_FOUND`
   */
  async getViewableMilestone(
    milestoneId: string,
    actor: AuthUser,
  ): Promise<MilestoneContext> {
    const milestone = await this.getMilestoneOrThrow(milestoneId);
    let contract: Contract;
    try {
      contract = await this.getViewableContract(milestone.contractId, actor);
    } catch (error) {
      if (error instanceof NotFoundError) {
        throw this.milestoneNotFound(milestoneId);
      }
      throw error;
    }
    const project = await this.projects.getProjectOrThrow(contract.projectId);
    return { milestone, contract, project };
  }

  // ---------- Đợt theo giai đoạn (không kiểm tra quyền; ghi thì chạy trong transaction của bên gọi) ----------

  /** Đợt của một giai đoạn kèm hợp đồng; chưa có hợp đồng / hợp đồng đã hủy / không có đợt đó → `null`. */
  async findStageMilestone(
    projectId: string,
    stageType: MilestoneStageType,
  ): Promise<StageMilestone | null> {
    const contract = await this.contracts.findByProjectId(projectId);
    if (!contract || contract.status === 'CANCELLED') return null;
    const milestone = contract.milestones?.find(
      (m) => m.stageType === stageType,
    );
    return milestone ? { milestone, contract } : null;
  }

  /**
   * Bước sau chỉ làm được khi khách đã trả đợt của giai đoạn trước. Không có hợp đồng / hợp đồng hủy / hợp đồng không
   * có đợt đó / đợt CANCELLED → không chặn. Gọi trước khi thay đổi dữ liệu.
   * @throws BusinessRuleError `PREVIOUS_MILESTONE_UNPAID`
   */
  async assertStagePaid(
    projectId: string,
    stageType: MilestoneStageType,
  ): Promise<void> {
    const found = await this.findStageMilestone(projectId, stageType);
    if (!found) return;
    const { milestone } = found;
    if (milestone.status === 'CANCELLED' || milestone.isPaid()) return;
    throw new BusinessRuleError(
      'PREVIOUS_MILESTONE_UNPAID',
      `Khách hàng cần thanh toán đợt ${STAGE_LABELS[stageType]} ("${milestone.name}") trước khi làm bước tiếp theo`,
      {
        projectId,
        stageType,
        milestoneId: milestone.id,
        milestoneStatus: milestone.status,
      },
    );
  }

  /**
   * Bản của giai đoạn được nộp: `review_deadline = now + review_window_days` (quy tắc 8). Đợt phải còn PENDING.
   * Dùng cho bàn giao (bắt buộc có đợt FINAL_PACKAGE); Layout / Products dùng `tryStartStageReview`.
   * @throws BusinessRuleError `STAGE_MILESTONE_NOT_FOUND` | `MILESTONE_NOT_PENDING`
   */
  async startStageReview(
    projectId: string,
    stageType: MilestoneStageType,
    now: Date,
  ): Promise<StageMilestone> {
    const locked = await this.lockStageMilestone(projectId, stageType);
    this.startReviewOf(locked, now);
    await this.contracts.saveMilestoneReview(locked.milestone);
    return locked;
  }

  /**
   * Như `startStageReview` cho Layout / Products, nơi đợt là tùy chọn: không có hợp đồng ACTIVE / không có đợt
   * (dữ liệu dev, hợp đồng không chia đợt theo giai đoạn) → `null` + log cảnh báo; đợt đã phát hành (vòng sửa sau khi
   * khách yêu cầu đổi báo giá) → không ghi hạn, `started = false`.
   */
  async tryStartStageReview(
    projectId: string,
    stageType: MilestoneStageType,
    now: Date,
  ): Promise<StageReview | null> {
    const locked = await this.findLockedStageMilestone(projectId, stageType);
    if (!locked) {
      this.logger.warn(
        `Dự án ${projectId} không có hợp đồng ACTIVE với đợt ${stageType}: không ghi hạn duyệt`,
      );
      return null;
    }
    if (locked.milestone.status !== 'PENDING') {
      return { ...locked, started: false };
    }
    this.startReviewOf(locked, now);
    await this.contracts.saveMilestoneReview(locked.milestone);
    return { ...locked, started: true };
  }

  /** Khách trả bản về để sửa: bỏ `review_deadline`. @throws BusinessRuleError `STAGE_MILESTONE_NOT_FOUND` | `MILESTONE_NOT_PENDING` */
  async clearStageReview(
    projectId: string,
    stageType: MilestoneStageType,
  ): Promise<void> {
    const { milestone } = await this.lockStageMilestone(projectId, stageType);
    milestone.clearReview();
    await this.contracts.saveMilestoneReview(milestone);
  }

  /** Như `clearStageReview` cho Layout / Products: không có đợt / đợt đã phát hành → bỏ qua. */
  async tryClearStageReview(
    projectId: string,
    stageType: MilestoneStageType,
  ): Promise<void> {
    const locked = await this.findLockedStageMilestone(projectId, stageType);
    if (!locked || locked.milestone.status !== 'PENDING') return;
    locked.milestone.clearReview();
    await this.contracts.saveMilestoneReview(locked.milestone);
  }

  /**
   * Hàm chung khi khách duyệt (hoặc job tự duyệt) bản của một giai đoạn: đợt PENDING → INVOICED, ghi
   * `approved_version_id`, `approved_at`, `auto_approved`, `due_date`. Đợt đã INVOICED | PAID | OVERDUE → `null`,
   * không đổi gì (kể cả khi `versionId` khác version đã duyệt). Bên gọi gửi email (`notifyMilestoneInvoiced`) sau commit.
   * @throws BusinessRuleError `STAGE_MILESTONE_NOT_FOUND` | `INVALID_MILESTONE_STATUS_TRANSITION`
   */
  async approveStageMilestone(
    projectId: string,
    stageType: MilestoneStageType,
    versionId: string,
    now: Date,
    autoApproved = false,
  ): Promise<StageMilestone | null> {
    const locked = await this.lockStageMilestone(projectId, stageType);
    return this.releaseStage(locked, versionId, now, autoApproved);
  }

  /** Như `approveStageMilestone` cho Layout / Products: không có hợp đồng ACTIVE / không có đợt → `null` + log. */
  async tryApproveStageMilestone(
    projectId: string,
    stageType: MilestoneStageType,
    versionId: string,
    now: Date,
    autoApproved = false,
  ): Promise<StageMilestone | null> {
    const locked = await this.findLockedStageMilestone(projectId, stageType);
    if (!locked) {
      this.logger.warn(
        `Dự án ${projectId} không có hợp đồng ACTIVE với đợt ${stageType}: không phát hành đợt`,
      );
      return null;
    }
    return this.releaseStage(locked, versionId, now, autoApproved);
  }

  /** Hạn thanh toán của đợt phát hành lúc `now`: ngày (giờ Việt Nam) + `PAYMENT_DUE_DAYS`, `YYYY-MM-DD`. */
  paymentDueDate(now: Date): string {
    return this.toVnDate(
      new Date(now.getTime() + this.paymentDueDays * DAY_MS),
    );
  }

  /**
   * Ghi nhận đợt đã thanh toán (gọi trong transaction của module payments, không kiểm tra quyền):
   * INVOICED | OVERDUE → PAID; đợt DEPOSIT và dự án đang CONTRACT_PENDING → IN_DESIGN.
   * Dự án QUOTING → COMPLETED, hợp đồng ACTIVE → COMPLETED khi **trả đủ**: đợt FINAL_PACKAGE đã PAID và mọi đợt khác
   * (trừ CANCELLED) cũng PAID (quy tắc 13, v17). Đợt cuối trả trước → dự án đóng khi đợt còn thiếu được trả. Khách chỉ
   * duyệt được bản cuối sau khi báo giá ACCEPTED, nên đợt cuối PAID đã bao hàm điều kiện báo giá.
   * Đợt không còn chờ thanh toán (đã PAID / CANCELLED) → `null` (khách trả trùng, Staff xử lý hoàn tiền).
   * @throws NotFoundError `MILESTONE_NOT_FOUND` | `CONTRACT_NOT_FOUND` | `PROJECT_NOT_FOUND`
   */
  async markMilestonePaid(
    milestoneId: string,
    now: Date,
  ): Promise<MilestoneContext | null> {
    const locked = await this.contracts.findMilestoneByIdForUpdate(milestoneId);
    if (!locked) throw this.milestoneNotFound(milestoneId);
    if (!locked.isPayable()) return null;
    locked.markPaid(now);
    await this.contracts.saveMilestonePayment(locked);

    const contract = await this.getContractOrThrow(locked.contractId);
    let project = await this.projects.getProjectOrThrow(contract.projectId);
    if (
      locked.stageType === 'DEPOSIT' &&
      project.status === 'CONTRACT_PENDING'
    ) {
      project = await this.projects.startDesignAfterDeposit(project.id);
    }
    if (project.status === 'QUOTING' && this.isFullyPaid(contract)) {
      project = await this.projects.completeProject(project.id, now);
      if (contract.status === 'ACTIVE') {
        contract.complete(now);
        await this.contracts.saveCompletion(contract);
      } else {
        this.logger.warn(
          `Hợp đồng ${contract.contractNo} không ACTIVE (${contract.status}) khi đợt cuối được thanh toán`,
        );
      }
    }
    return { milestone: locked, contract, project };
  }

  // ---------- Job (module scheduler) ----------

  /** Đợt theo giai đoạn đã quá hạn duyệt mà khách chưa duyệt / chưa yêu cầu sửa (PENDING, hợp đồng ACTIVE). */
  async findMilestonesDueForAutoApproval(now: Date): Promise<StageMilestone[]> {
    const milestones = await this.contracts.findPendingPastReviewDeadline(now);
    return milestones.map((milestone) => ({
      milestone,
      contract: milestone.contract!,
    }));
  }

  /**
   * Job không tự duyệt được (bản không đạt điều kiện duyệt, dự án sai trạng thái…): bỏ `review_deadline` để job không
   * thử lại mãi (một transaction), commit xong email Staff phụ trách.
   */
  async abandonAutoApproval(
    projectId: string,
    stageType: MilestoneStageType,
    reason: string,
  ): Promise<void> {
    await this.uow.run(() => this.tryClearStageReview(projectId, stageType));
    const project = await this.projects.getProjectOrThrow(projectId);
    const staff = await this.users.findById(project.staffId);
    if (staff) {
      await this.sendQuietly(
        staff,
        autoApprovalBlockedEmail({
          fullName: staff.fullName,
          projectTitle: project.title,
          stageLabel: STAGE_LABELS[stageType],
          reason,
        }),
      );
    }
  }

  /**
   * Job OVERDUE: đợt INVOICED quá `due_date` (trước hôm nay, giờ Việt Nam) → OVERDUE, mỗi đợt một transaction (khóa
   * dòng, kiểm lại trạng thái vì khách có thể vừa trả). Commit xong email khách và Staff phụ trách. Trả số đợt đã đổi.
   */
  async markOverdueMilestones(): Promise<number> {
    const today = this.toVnDate(this.clock.now());
    const candidates = await this.contracts.findInvoicedPastDueDate(today);
    let marked = 0;
    for (const candidate of candidates) {
      try {
        const overdue = await this.uow.run(async () => {
          const locked = await this.contracts.findMilestoneByIdForUpdate(
            candidate.id,
          );
          if (!locked?.isOverdueOn(today)) return null;
          locked.markOverdue();
          await this.contracts.saveMilestoneStatus(locked);
          return locked;
        });
        if (!overdue) continue;
        marked++;
        await this.notifyOverdue(overdue, candidate.contract!);
      } catch (error) {
        this.logger.error(
          `Không đánh dấu quá hạn được đợt ${candidate.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return marked;
  }

  // ---------- Email đợt thanh toán (gọi sau commit; lỗi gửi chỉ ghi log) ----------

  /** Báo khách: bản mới của giai đoạn chờ duyệt, kèm hạn duyệt (chỉ khi vừa ghi hạn). */
  async notifyStageReview(
    project: Project,
    review: StageReview | null,
    versionTitle: string,
  ): Promise<void> {
    if (!review?.started || !review.milestone.reviewDeadline) return;
    const customer = await this.users.findById(project.customerId);
    if (!customer) return;
    await this.sendQuietly(
      customer,
      stageReviewEmail({
        fullName: customer.fullName,
        projectTitle: project.title,
        stageLabel: STAGE_LABELS[review.milestone.stageType],
        versionTitle,
        milestoneName: review.milestone.name,
        reviewDeadline: this.formatVnDateTime(review.milestone.reviewDeadline),
      }),
    );
  }

  /** Báo khách: đợt vừa phát hành, số tiền và hạn thanh toán. */
  async notifyMilestoneInvoiced(
    project: Project,
    released: StageMilestone | null,
  ): Promise<void> {
    if (!released) return;
    const customer = await this.users.findById(project.customerId);
    if (!customer) return;
    await this.sendQuietly(
      customer,
      paymentRequestEmail({
        fullName: customer.fullName,
        contractNo: released.contract.contractNo,
        projectTitle: project.title,
        milestoneName: released.milestone.name,
        amount: formatVnd(released.milestone.amount),
        dueDate: this.formatVnDate(released.milestone.dueDate),
      }),
    );
  }

  /** Xóa file trên FileStorage, lỗi chỉ ghi log (file mồ côi không ảnh hưởng dữ liệu). */
  async deleteFileQuietly(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(
        `Không xóa được file ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  // ---------- Private ----------

  /** Customer chỉ thấy hợp đồng sau khi Staff gửi ký; các role khác theo quyền xem dự án. */
  private isVisibleTo(contract: Contract, actor: AuthUser): boolean {
    return actor.role !== 'CUSTOMER' || contract.esignStatus !== 'NOT_SENT';
  }

  private toNewMilestones(
    milestones: readonly MilestoneInput[],
  ): NewMilestone[] {
    return milestones.map((m) => ({
      seqNo: m.seqNo,
      name: m.name,
      stageType: m.stageType,
      amount: m.amount,
      dueTrigger: m.dueTrigger,
      status: 'PENDING',
    }));
  }

  /** Header `%PDF-`, ≤ 20 MB, pdf-lib đọc được (không hỏng, không mã hóa). */
  private async isValidPdf(data: Buffer): Promise<boolean> {
    return (
      data.length <= MAX_CONTRACT_PDF_BYTES &&
      data.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE) &&
      (await this.pdf.isReadablePdf(data))
    );
  }

  /** Multer đọc tên file theo latin1; client gửi UTF-8 (tên tiếng Việt) → giải mã lại. */
  private normalizeFileName(originalName: string): string {
    const name = Buffer.from(originalName, 'latin1').toString('utf8').trim();
    return (name || 'contract.pdf').slice(0, MAX_FILE_NAME_LENGTH);
  }

  /** `HD-YYMMDD-XXXX`, ngày theo giờ Việt Nam. */
  private generateContractNo(): string {
    const local = new Date(this.clock.now().getTime() + VN_OFFSET_MS);
    const yy = String(local.getUTCFullYear() % 100).padStart(2, '0');
    const mm = String(local.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(local.getUTCDate()).padStart(2, '0');
    let suffix = '';
    for (let i = 0; i < CONTRACT_NO_SUFFIX_LENGTH; i++) {
      suffix += CONTRACT_NO_ALPHABET[randomInt(CONTRACT_NO_ALPHABET.length)];
    }
    return `HD-${yy}${mm}${dd}-${suffix}`;
  }

  /** Khóa đợt của giai đoạn; hợp đồng phải ACTIVE. @throws BusinessRuleError `STAGE_MILESTONE_NOT_FOUND` */
  private async lockStageMilestone(
    projectId: string,
    stageType: MilestoneStageType,
  ): Promise<StageMilestone> {
    const locked = await this.findLockedStageMilestone(projectId, stageType);
    if (!locked) {
      const contract = await this.contracts.findByProjectId(projectId);
      throw new BusinessRuleError(
        'STAGE_MILESTONE_NOT_FOUND',
        'Dự án chưa có hợp đồng ACTIVE với đợt thanh toán của giai đoạn này',
        { projectId, stageType, contractStatus: contract?.status ?? null },
      );
    }
    return locked;
  }

  /** Khóa đợt của giai đoạn; không có hợp đồng ACTIVE / không có đợt → `null`. */
  private async findLockedStageMilestone(
    projectId: string,
    stageType: MilestoneStageType,
  ): Promise<StageMilestone | null> {
    const contract = await this.contracts.findByProjectId(projectId);
    if (contract?.status !== 'ACTIVE') return null;
    const milestone = await this.contracts.findMilestoneByStageForUpdate(
      contract.id,
      stageType,
    );
    return milestone ? { milestone, contract } : null;
  }

  /** `review_deadline = now + review_window_days`. @throws BusinessRuleError `MILESTONE_NOT_PENDING` */
  private startReviewOf(locked: StageMilestone, now: Date): void {
    const days = locked.contract.reviewWindowDays;
    locked.milestone.startReview(new Date(now.getTime() + days * DAY_MS));
  }

  /** Phát hành đợt đã khóa (PENDING → INVOICED, hạn trả); đã phát hành → `null`. */
  private async releaseStage(
    locked: StageMilestone,
    versionId: string,
    now: Date,
    autoApproved: boolean,
  ): Promise<StageMilestone | null> {
    const released = locked.milestone.approveStage(
      versionId,
      now,
      autoApproved,
      this.paymentDueDate(now),
    );
    if (!released) return null;
    await this.contracts.saveMilestoneReview(locked.milestone);
    return locked;
  }

  /** Đợt FINAL_PACKAGE đã PAID và mọi đợt khác (trừ CANCELLED) cũng PAID. */
  private isFullyPaid(contract: Contract): boolean {
    const milestones = contract.milestones ?? [];
    return (
      milestones.some(
        (m) => m.stageType === 'FINAL_PACKAGE' && m.status === 'PAID',
      ) &&
      milestones.every((m) => m.status === 'PAID' || m.status === 'CANCELLED')
    );
  }

  /** Email khách và Staff phụ trách: đợt vừa chuyển OVERDUE. */
  private async notifyOverdue(
    milestone: PaymentMilestone,
    contract: Contract,
  ): Promise<void> {
    const project = await this.projects.getProjectOrThrow(contract.projectId);
    const [customer, staff] = await Promise.all([
      this.users.findById(project.customerId),
      this.users.findById(project.staffId),
    ]);
    const base = {
      contractNo: contract.contractNo,
      projectTitle: project.title,
      milestoneName: milestone.name,
      amount: formatVnd(milestone.amount),
      dueDate: this.formatVnDate(milestone.dueDate) ?? '',
    };
    if (customer) {
      await this.sendQuietly(
        customer,
        paymentOverdueEmail({ ...base, fullName: customer.fullName }),
      );
    }
    if (staff) {
      await this.sendQuietly(
        staff,
        paymentOverdueEmail({
          ...base,
          fullName: staff.fullName,
          customerName: customer?.fullName ?? '',
        }),
      );
    }
  }

  /** Email thông báo: lỗi chỉ ghi log, không làm hỏng thao tác đã commit. */
  private async sendQuietly(to: User, content: MailContent): Promise<void> {
    try {
      await this.mailer.send({ to: to.email, ...content });
    } catch (error) {
      this.logger.error(
        `Không gửi được email "${content.subject}" cho user ${to.id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** `YYYY-MM-DD` theo giờ Việt Nam. */
  private toVnDate(date: Date): string {
    return new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
  }

  /** `YYYY-MM-DD` → `dd/MM/yyyy`; `null` giữ nguyên. */
  private formatVnDate(date: string | null): string | null {
    return date
      ? `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`
      : null;
  }

  /** `dd/MM/yyyy HH:mm` theo giờ Việt Nam. */
  private formatVnDateTime(date: Date): string {
    const iso = new Date(date.getTime() + VN_OFFSET_MS).toISOString();
    return `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)} ${iso.slice(11, 16)}`;
  }

  private async getMilestoneOrThrow(id: string): Promise<PaymentMilestone> {
    const milestone = await this.contracts.findMilestoneById(id);
    if (!milestone) throw this.milestoneNotFound(id);
    return milestone;
  }

  private milestoneNotFound(milestoneId: string): NotFoundError {
    return new NotFoundError(
      'MILESTONE_NOT_FOUND',
      'Không tìm thấy đợt thanh toán',
      { milestoneId },
    );
  }

  private contractNotFound(details: Record<string, unknown>): NotFoundError {
    return new NotFoundError(
      'CONTRACT_NOT_FOUND',
      'Không tìm thấy hợp đồng',
      details,
    );
  }

  private contractAlreadyExists(projectId: string): ConflictError {
    return new ConflictError(
      'CONTRACT_ALREADY_EXISTS',
      'Dự án đã có hợp đồng',
      { projectId },
    );
  }

  private contractNoGenerationFailed(): ConflictError {
    return new ConflictError(
      'CONTRACT_NO_GENERATION_FAILED',
      'Không sinh được số hợp đồng duy nhất, vui lòng thử lại',
    );
  }

  // ---------- thống kê (dashboard Admin) ----------

  /**
   * Hợp đồng ACTIVE (số lượng, tổng `total_design_fee`) và tiền còn phải thu: tổng đợt INVOICED + OVERDUE,
   * số đợt OVERDUE. Tiền là chuỗi VND 2 chữ số thập phân.
   */
  async getReceivableStats(): Promise<{
    activeContracts: number;
    activeContractValue: string;
    outstanding: string;
    overdueMilestones: number;
  }> {
    const [contracts, milestones] = await Promise.all([
      this.contracts.sumDesignFeeByStatus(),
      this.contracts.sumMilestoneAmountByStatus(),
    ]);
    const outstanding = new Decimal(milestones.INVOICED?.total ?? 0).plus(
      milestones.OVERDUE?.total ?? 0,
    );
    return {
      activeContracts: contracts.ACTIVE?.count ?? 0,
      activeContractValue: new Decimal(contracts.ACTIVE?.total ?? 0).toFixed(2),
      outstanding: outstanding.toFixed(2),
      overdueMilestones: milestones.OVERDUE?.count ?? 0,
    };
  }
}
