import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../common/errors/index.js';
import {
  contractSignedCustomerEmail,
  contractSignedEmail,
} from '../../common/mail-templates/contract-signed.template.js';
import { contractSigningOtpEmail } from '../../common/mail-templates/contract-signing-otp.template.js';
import { contractSigningRequestEmail } from '../../common/mail-templates/contract-signing-request.template.js';
import type { MailContent } from '../../common/mail-templates/mail-layout.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  CONTRACT_PDF_RENDERER,
  type ContractPdfRenderer,
} from '../../common/ports/contract-pdf-renderer.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { OtpService } from '../otp/otp.service.js';
import { ProjectsService } from '../projects/projects.service.js';
import type { User } from '../users/entities/user.entity.js';
import { UsersService } from '../users/users.service.js';
import { ContractsRepository } from './contracts.repository.js';
import { ContractsService } from './contracts.service.js';
import type { Contract } from './entities/contract.entity.js';
import type { PaymentMilestone } from './entities/payment-milestone.entity.js';

/** Customer nhập khi ký (đã tick đồng ý, kiểm ở DTO). */
export interface SignContractInput {
  otp: string;
  signerName: string;
}

/** IP, user agent của request ký (bằng chứng ở `contract_signatures`). */
export interface SigningClient {
  ipAddress: string | null;
  userAgent: string | null;
}

/** Giờ Việt Nam (UTC+7) cho `signed_date`. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const MAX_IP_LENGTH = 45;
const MAX_USER_AGENT_LENGTH = 500;

/**
 * Ký hợp đồng trong hệ thống, ký xong tự kích hoạt (DB_CONTEXT §4.3, §6 quy tắc 4; ARCHITECTURE §5):
 * - Đại diện công ty ký sẵn trên PDF ngoài hệ thống; trong hệ thống **chỉ customer ký**.
 * - Staff phụ trách gửi ký (cần file chưa ký + tổng các đợt = phí thiết kế), rút lại khi customer chưa ký.
 * - Customer của dự án nhận OTP `CONTRACT_SIGNING` (gắn id hợp đồng), gõ đúng họ tên rồi ký; hệ thống đối chiếu SHA-256 file
 *   chưa ký, sinh PDF đã ký (khung chữ ký tại chỗ ký, trang chứng nhận) kèm SHA-256, ghi `contract_signatures`.
 * - Ký xong hợp đồng tự kích hoạt trong cùng transaction: DRAFT → ACTIVE, đợt DEPOSIT → INVOICED
 *   (không có bước Staff kích hoạt). Khách trả cọc (module payments) → dự án sang IN_DESIGN.
 */
@Injectable()
export class ContractSigningService {
  private readonly logger = new Logger(ContractSigningService.name);

  constructor(
    private readonly contracts: ContractsRepository,
    private readonly contractsService: ContractsService,
    private readonly projects: ProjectsService,
    private readonly users: UsersService,
    private readonly otp: OtpService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
    @Inject(CONTRACT_PDF_RENDERER) private readonly pdf: ContractPdfRenderer,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  /**
   * Staff gửi ký: NOT_SENT → AWAITING_CUSTOMER. Commit xong email báo customer.
   * @throws NotFoundError `CONTRACT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `CONTRACT_FILE_MISSING` | `MILESTONE_TOTAL_MISMATCH` | `INVALID_MILESTONES`
   *   | `CONTRACT_NOT_DRAFT` | `INVALID_ESIGN_STATUS_TRANSITION` | `CONTRACT_SIGNATURE_SLOT_MISSING`
   */
  async requestSigning(id: string, actor: AuthUser): Promise<Contract> {
    const managed = await this.contractsService.getManagedContract(id, actor);
    if (managed.isEditable() && managed.unsignedFileKey) {
      // File upload trước v25 chưa được kiểm chỗ ký; đọc file ngoài transaction.
      const file = await this.storage.read(managed.unsignedFileKey);
      if (file) await this.contractsService.assertHasSignatureSlot(file);
    }
    const contract = await this.uow.run(async () => {
      const current = await this.lockContract(id);
      if (!current.unsignedFileKey || !current.unsignedFileHash) {
        throw new BusinessRuleError(
          'CONTRACT_FILE_MISSING',
          'Chưa upload file hợp đồng (đã có chữ ký công ty) để gửi ký',
          { contractId: id },
        );
      }
      this.contractsService.assertValidMilestones(
        current.totalDesignFee,
        current.milestones ?? [],
      );
      current.requestSigning(this.clock.now());
      await this.contracts.saveEsign(current);
      return current;
    });

    const project = await this.projects.getAccessibleProject(
      contract.projectId,
      actor,
    );
    const customer = await this.users.findById(project.customerId);
    if (customer) {
      await this.sendQuietly(
        customer,
        contractSigningRequestEmail({
          fullName: customer.fullName,
          contractNo: contract.contractNo,
          projectTitle: project.title,
        }),
      );
    }
    return this.contractsService.getContractOrThrow(id);
  }

  /**
   * Staff rút yêu cầu ký khi customer chưa ký: AWAITING_CUSTOMER → NOT_SENT (sửa được hợp đồng lại).
   * @throws NotFoundError `CONTRACT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_STAFF`
   * @throws BusinessRuleError `CONTRACT_NOT_DRAFT` | `INVALID_ESIGN_STATUS_TRANSITION`
   */
  async withdrawSigning(id: string, actor: AuthUser): Promise<void> {
    await this.contractsService.getManagedContract(id, actor);
    await this.uow.run(async () => {
      const contract = await this.lockContract(id);
      contract.withdrawSigning();
      await this.contracts.saveEsign(contract);
    });
  }

  /**
   * Customer của dự án yêu cầu OTP ký (gửi email). Trả thời hạn OTP (phút).
   * @throws NotFoundError `CONTRACT_NOT_FOUND`
   * @throws BusinessRuleError `CONTRACT_NOT_AWAITING_SIGNATURE`
   * @throws TooManyRequestsError `OTP_RESEND_TOO_SOON`
   */
  async sendSignatureOtp(id: string, actor: AuthUser): Promise<number> {
    const contract = await this.getContractForCustomer(id, actor);
    const customer = await this.getSignerOrThrow(actor.id);
    await this.otp.assertCanResend(customer.id, 'CONTRACT_SIGNING');
    const code = await this.otp.issue(customer.id, 'CONTRACT_SIGNING', {
      scope: contract.id,
    });
    // Không có email thì customer không ký được: lỗi gửi mail trả về cho client.
    const mail = contractSigningOtpEmail({
      fullName: customer.fullName,
      contractNo: contract.contractNo,
      otp: code,
      expiresInMinutes: this.otp.ttlMinutes,
    });
    await this.mailer.send({ to: customer.email, ...mail });
    return this.otp.ttlMinutes;
  }

  /**
   * Customer ký bằng họ tên + OTP. Thứ tự (ARCHITECTURE §5): kiểm họ tên → OTP + SHA-256 file chưa ký → sinh PDF đã ký và upload
   * → transaction ghi chữ ký + file đã ký + kích hoạt hợp đồng (DRAFT → ACTIVE, đợt `ON_CONTRACT_ACTIVE` → INVOICED)
   * → commit xong email báo Staff phụ trách, xác nhận với customer (kèm SHA-256 file đã ký) và yêu cầu customer thanh toán đợt cọc.
   * @throws NotFoundError `CONTRACT_NOT_FOUND`
   * @throws BusinessRuleError `CONTRACT_NOT_AWAITING_SIGNATURE` | `SIGNER_NAME_MISMATCH` | `OTP_INVALID` | `OTP_EXPIRED` | `CONTRACT_FILE_TAMPERED`
   *   | `MILESTONE_TOTAL_MISMATCH` | `INVALID_MILESTONES`
   * @throws TooManyRequestsError `OTP_TOO_MANY_ATTEMPTS`
   * @throws ConflictError `CONTRACT_ALREADY_SIGNED`
   */
  async sign(
    id: string,
    actor: AuthUser,
    input: SignContractInput,
    client: SigningClient,
  ): Promise<Contract> {
    const contract = await this.getContractForCustomer(id, actor);
    const project = await this.projects.getAccessibleProject(
      contract.projectId,
      actor,
    );
    const customer = await this.getSignerOrThrow(actor.id);

    // Họ tên kiểm trước OTP: gõ sai tên không làm mất mã OTP.
    if (
      this.normalizeName(input.signerName) !==
      this.normalizeName(customer.fullName)
    ) {
      throw new BusinessRuleError(
        'SIGNER_NAME_MISMATCH',
        'Họ tên không khớp với họ tên tài khoản của bạn',
      );
    }

    // 1. Ngoài transaction: OTP (tăng attempt_count không bị rollback), rồi đối chiếu hash file chưa ký.
    await this.otp.verify(
      customer.id,
      'CONTRACT_SIGNING',
      input.otp,
      contract.id,
    );
    const unsigned = contract.unsignedFileKey
      ? await this.storage.read(contract.unsignedFileKey)
      : null;
    const documentHash = unsigned
      ? createHash('sha256').update(unsigned).digest('hex')
      : null;
    if (
      !unsigned ||
      !documentHash ||
      documentHash !== contract.unsignedFileHash
    ) {
      throw new BusinessRuleError(
        'CONTRACT_FILE_TAMPERED',
        'File hợp đồng không khớp với bản đã gửi ký, vui lòng liên hệ Staff phụ trách',
        { contractId: id },
      );
    }

    // 2. Ngoài transaction: sinh PDF đã ký và upload.
    const now = this.clock.now();
    const ipAddress = client.ipAddress?.slice(0, MAX_IP_LENGTH) ?? null;
    const signedPdf = await this.pdf.renderSignedContract(unsigned, {
      contractNo: contract.contractNo,
      projectCode: project.code,
      signerName: customer.fullName,
      signerEmail: customer.email,
      signedAt: now,
    });
    const signedHash = createHash('sha256').update(signedPdf).digest('hex');
    const key = `contracts/${id}/signed-${now.getTime()}.pdf`;
    await this.storage.save(key, signedPdf, 'application/pdf');

    // 3. Transaction: ghi chữ ký + file đã ký, kích hoạt hợp đồng, phát hành đợt cọc; lỗi thì bỏ file vừa upload.
    let invoiced: PaymentMilestone[];
    try {
      invoiced = await this.uow.run(async () => {
        const current = await this.lockContract(id);
        if (current.unsignedFileHash !== documentHash) {
          throw new BusinessRuleError(
            'CONTRACT_FILE_TAMPERED',
            'File hợp đồng đã thay đổi trong lúc ký, vui lòng thử lại',
            { contractId: id },
          );
        }
        current.markSigned({
          key,
          name: `${current.contractNo}-signed.pdf`,
          hash: signedHash,
          signedDate: this.toVnDate(now),
          now,
        });
        const inserted = await this.contracts.insertSignature({
          contractId: id,
          signerId: customer.id,
          signerNameSnapshot: customer.fullName,
          signerEmailSnapshot: customer.email,
          documentHash,
          ipAddress,
          userAgent: client.userAgent?.slice(0, MAX_USER_AGENT_LENGTH) ?? null,
          signedAt: now,
        });
        if (!inserted) {
          throw new ConflictError(
            'CONTRACT_ALREADY_SIGNED',
            'Hợp đồng đã được ký',
            { contractId: id },
          );
        }
        await this.contracts.saveEsign(current);
        return this.activate(current, now);
      });
    } catch (error) {
      await this.contractsService.deleteFileQuietly(key);
      throw error;
    }

    // 4. Commit xong: báo Staff phụ trách, xác nhận với customer, yêu cầu customer thanh toán đợt vừa phát hành.
    const staff = await this.users.findById(project.staffId);
    if (staff) {
      await this.sendQuietly(
        staff,
        contractSignedEmail({
          fullName: staff.fullName,
          contractNo: contract.contractNo,
          projectTitle: project.title,
          customerName: customer.fullName,
        }),
      );
    }
    await this.sendQuietly(
      customer,
      contractSignedCustomerEmail({
        fullName: customer.fullName,
        contractNo: contract.contractNo,
        projectTitle: project.title,
        signedFileHash: signedHash,
      }),
    );
    for (const milestone of invoiced) {
      await this.contractsService.notifyMilestoneInvoiced(project, {
        milestone,
        contract,
      });
    }
    return this.contractsService.getContractOrThrow(id);
  }

  // ---------- Private ----------

  /**
   * Kích hoạt hợp đồng vừa ký (trong transaction ký): tổng các đợt = phí thiết kế, DRAFT → ACTIVE,
   * các đợt `ON_CONTRACT_ACTIVE` (DEPOSIT) → INVOICED. Dự án giữ CONTRACT_PENDING đến khi đợt cọc PAID.
   * Trả các đợt vừa phát hành.
   * @throws BusinessRuleError `CONTRACT_NOT_SIGNED` | `MILESTONE_TOTAL_MISMATCH` | `INVALID_MILESTONES`
   *   | `INVALID_CONTRACT_STATUS_TRANSITION`
   */
  private async activate(
    contract: Contract,
    now: Date,
  ): Promise<PaymentMilestone[]> {
    const milestones = contract.milestones ?? [];
    this.contractsService.assertValidMilestones(
      contract.totalDesignFee,
      milestones,
    );
    contract.activate(now);
    const invoiced = milestones.filter(
      (m) => m.dueTrigger === 'ON_CONTRACT_ACTIVE',
    );
    const dueDate = this.contractsService.paymentDueDate(now);
    for (const m of invoiced) m.invoice(now, dueDate);
    await this.contracts.saveActivation(contract, invoiced);
    return invoiced;
  }

  /** Khóa dòng hợp đồng đến hết transaction rồi đọc lại kèm `milestones`. */
  private async lockContract(id: string): Promise<Contract> {
    await this.contracts.findByIdForUpdate(id);
    return this.contractsService.getContractOrThrow(id);
  }

  /**
   * Hợp đồng customer (của dự án) đang chờ ký. Customer khác / chưa gửi ký → 404 (không lộ hợp đồng).
   * @throws NotFoundError `CONTRACT_NOT_FOUND`
   * @throws BusinessRuleError `CONTRACT_NOT_AWAITING_SIGNATURE`
   */
  private async getContractForCustomer(
    id: string,
    actor: AuthUser,
  ): Promise<Contract> {
    const contract = await this.contractsService.getViewableContract(id, actor);
    if (
      contract.status !== 'DRAFT' ||
      contract.esignStatus !== 'AWAITING_CUSTOMER'
    ) {
      throw new BusinessRuleError(
        'CONTRACT_NOT_AWAITING_SIGNATURE',
        'Hợp đồng không ở trạng thái chờ khách hàng ký',
        { status: contract.status, esignStatus: contract.esignStatus },
      );
    }
    return contract;
  }

  /** @throws NotFoundError `USER_NOT_FOUND` */
  private async getSignerOrThrow(id: string): Promise<User> {
    const user = await this.users.findById(id);
    if (!user) {
      throw new NotFoundError('USER_NOT_FOUND', 'Không tìm thấy tài khoản');
    }
    return user;
  }

  /** So họ tên: không phân biệt hoa thường, khoảng trắng thừa, kiểu gõ dấu tổ hợp / dựng sẵn. */
  private normalizeName(name: string): string {
    return name
      .normalize('NFC')
      .trim()
      .replace(/\s+/g, ' ')
      .toLocaleLowerCase('vi');
  }

  /** `YYYY-MM-DD` theo giờ Việt Nam. */
  private toVnDate(date: Date): string {
    return new Date(date.getTime() + VN_OFFSET_MS).toISOString().slice(0, 10);
  }

  /** Email thông báo: lỗi chỉ ghi log, không làm hỏng thao tác đã commit. */
  private async sendQuietly(to: User, mail: MailContent): Promise<void> {
    try {
      await this.mailer.send({ to: to.email, ...mail });
    } catch (error) {
      this.logger.error(
        `Không gửi được email "${mail.subject}" cho user ${to.id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
