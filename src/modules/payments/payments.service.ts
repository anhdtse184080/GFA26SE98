import { randomInt } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  ConflictError,
  DomainError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from '../../common/errors/index.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import { formatVnd } from '../../common/mail-templates/mail-layout.js';
import { paymentReceivedEmail } from '../../common/mail-templates/payment-received.template.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import {
  PAYMENT_GATEWAY,
  type PaymentGateway,
} from '../../common/ports/payment-gateway.js';
import type { EnvironmentVariables } from '../../config/env.validation.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import {
  ContractsService,
  type MilestoneContext,
} from '../contracts/contracts.service.js';
import type { MilestoneStageType } from '../contracts/entities/payment-milestone.entity.js';
import { ProjectNotificationsService } from '../projects/project-notifications.service.js';
import { UsersService } from '../users/users.service.js';
import type {
  PaymentTransaction,
  PaymentTransactionStatus,
  PaymentTransactionType,
} from './entities/payment-transaction.entity.js';
import { PaymentsRepository } from './payments.repository.js';

/** Việc Lead làm được ngay sau khi khách trả một đợt; đợt không có ở đây không email Lead. */
const LEAD_NEXT_STEP: Partial<Record<MilestoneStageType, string>> = {
  DEPOSIT:
    'Dự án đã vào bước thiết kế. Vui lòng tạo concept và gửi cho khách chọn.',
  LAYOUT_2D: 'Bạn có thể chọn sản phẩm cho từng món trong bản 3D.',
  RENDER_3D: 'Khi khách đã chấp nhận báo giá, bạn có thể nộp hồ sơ bàn giao.',
};

/** Tham số trang lịch sử giao dịch. */
export interface ListPaymentTransactionsInput extends PageRequest {
  projectId?: string;
  status?: PaymentTransactionStatus;
}

/** Link thanh toán vừa tạo cho một đợt. */
export interface CreatedPayment {
  transaction: PaymentTransaction;
  checkoutUrl: string;
  qrCode: string;
  expiresAt: Date;
}

/** Kết quả từ cổng: đã trả (kèm số tiền nhận) hoặc thất bại (hủy / hết hạn / thay link). */
type PaymentOutcome =
  | { paid: true; amount: number; reference: string | null }
  | { paid: false; reason: string };

const ORDER_CODE_MAX_ATTEMPTS = 3;
const REPLACED_REASON = 'Thay bằng link thanh toán mới';

/**
 * Thanh toán đợt qua cổng PayOS (DB_CONTEXT §4.4, §6 quy tắc 4, 8):
 * - Customer của dự án tạo link cho đợt INVOICED | OVERDUE → giao dịch PENDING (`gateway_txn_ref` = orderCode).
 *   Giao dịch PENDING cũ của đợt được đối soát trước: đã trả thì ghi nhận, chưa trả thì hủy link cũ.
 * - Webhook PayOS (đã kiểm chữ ký) hoặc đối soát khi xem giao dịch → SUCCESS → đợt PAID
 *   (đợt DEPOSIT: dự án CONTRACT_PENDING → IN_DESIGN), cùng transaction. Xử lý lặp lại không đổi gì.
 * - Không gọi cổng trong transaction (ARCHITECTURE §5).
 */
@Injectable()
export class PaymentsService {
  private readonly logger = new Logger(PaymentsService.name);

  constructor(
    private readonly payments: PaymentsRepository,
    private readonly contracts: ContractsService,
    private readonly users: UsersService,
    private readonly uow: UnitOfWork,
    private readonly config: ConfigService<EnvironmentVariables, true>,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly notifications: ProjectNotificationsService,
  ) {}

  /**
   * Customer tạo link thanh toán PayOS cho một đợt.
   * @throws ServiceUnavailableError `PAYMENT_GATEWAY_NOT_CONFIGURED` | `PAYMENT_GATEWAY_ERROR`
   * @throws NotFoundError `MILESTONE_NOT_FOUND`
   * @throws BusinessRuleError `MILESTONE_NOT_PAYABLE` | `INVALID_PAYMENT_AMOUNT`
   * @throws ConflictError `ORDER_CODE_GENERATION_FAILED`
   */
  async createPayment(
    milestoneId: string,
    actor: AuthUser,
  ): Promise<CreatedPayment> {
    this.assertGatewayConfigured();
    await this.contracts.getPayableMilestone(milestoneId, actor);

    // Đối soát giao dịch cũ: khách có thể đã trả mà webhook chưa về.
    for (const pending of await this.payments.findPendingByMilestone(
      milestoneId,
    )) {
      await this.callGateway(() =>
        this.syncWithGateway(pending, { cancelIfPending: true }),
      );
    }
    const { milestone } = await this.contracts.getPayableMilestone(
      milestoneId,
      actor,
    );
    const amount = new Decimal(milestone.amount);
    if (!amount.isInteger()) {
      throw new BusinessRuleError(
        'INVALID_PAYMENT_AMOUNT',
        'Số tiền thanh toán qua PayOS phải là số nguyên VND',
        { milestoneId, amount: milestone.amount },
      );
    }

    const transaction = await this.createPendingTransaction(
      milestoneId,
      milestone.amount,
      actor.id,
    );
    const orderCode = Number(transaction.gatewayTxnRef);
    const expiresAt = new Date(
      this.clock.now().getTime() +
        this.config.get('PAYMENT_LINK_TTL_MINUTES', { infer: true }) * 60_000,
    );
    const resultUrl = `${this.config
      .get('FRONTEND_URL', { infer: true })
      .replace(/\/+$/, '')}/payments/result?transactionId=${transaction.id}`;
    const payer = await this.users.findById(actor.id);

    try {
      const link = await this.gateway.createPaymentLink({
        orderCode,
        amount: amount.toNumber(),
        // Tài khoản không liên kết qua PayOS: nội dung chuyển khoản tối đa 9 ký tự.
        description: `TT${String(orderCode).slice(-7)}`,
        returnUrl: resultUrl,
        cancelUrl: resultUrl,
        expiredAt: expiresAt,
        buyerName: payer?.fullName,
        buyerEmail: payer?.email,
      });
      return {
        transaction,
        checkoutUrl: link.checkoutUrl,
        qrCode: link.qrCode,
        expiresAt,
      };
    } catch (error) {
      this.logger.error(
        `Không tạo được link PayOS cho giao dịch ${transaction.id}`,
        error instanceof Error ? error.stack : String(error),
      );
      await this.settle(transaction.id, {
        paid: false,
        reason: 'Không tạo được link thanh toán PayOS',
      });
      throw this.gatewayError();
    }
  }

  /**
   * Chi tiết giao dịch (ai xem được hợp đồng của đợt). Còn PENDING thì tra PayOS để đối soát
   * (dùng khi webhook chưa về, vd chạy localhost); lỗi tra cứu chỉ ghi log.
   * @throws NotFoundError `PAYMENT_TRANSACTION_NOT_FOUND`
   */
  async getTransaction(
    id: string,
    actor: AuthUser,
  ): Promise<PaymentTransaction> {
    const transaction = await this.getTransactionOrThrow(id);
    try {
      await this.contracts.getViewableMilestone(transaction.milestoneId, actor);
    } catch (error) {
      if (error instanceof NotFoundError) throw this.transactionNotFound(id);
      throw error;
    }
    if (
      transaction.isPending() &&
      transaction.gateway === this.gateway.code &&
      this.gateway.isConfigured()
    ) {
      try {
        await this.syncWithGateway(transaction, { cancelIfPending: false });
      } catch (error) {
        this.logger.warn(
          `Không đối soát được giao dịch ${id} với PayOS: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return this.getTransactionOrThrow(id);
    }
    return transaction;
  }

  /**
   * Lịch sử giao dịch của một hợp đồng (ai xem được hợp đồng). Không đối soát với cổng.
   * @throws NotFoundError `CONTRACT_NOT_FOUND`
   */
  async listByContract(
    contractId: string,
    actor: AuthUser,
    status?: PaymentTransactionStatus,
  ): Promise<PaymentTransaction[]> {
    await this.contracts.getViewableContract(contractId, actor);
    return this.payments.findByContract(contractId, status);
  }

  /**
   * Lịch sử giao dịch: Customer – dự án của mình, Staff – dự án mình phụ trách, Admin – tất cả.
   * Không đối soát với cổng.
   */
  list(
    actor: AuthUser,
    input: ListPaymentTransactionsInput,
  ): Promise<Paginated<PaymentTransaction>> {
    return this.payments.search(
      {
        ...this.scopeOf(actor),
        projectId: input.projectId,
        status: input.status,
      },
      { page: input.page, limit: input.limit },
    );
  }

  /**
   * Webhook của cổng. Sai chữ ký → 400; mã đơn không có trong hệ thống (webhook thử của PayOS) → bỏ qua.
   * @throws NotFoundError `PAYMENT_GATEWAY_NOT_FOUND`
   * @throws BadRequestError `INVALID_WEBHOOK_SIGNATURE`
   */
  async handleWebhook(gateway: string, body: unknown): Promise<void> {
    if (gateway.toUpperCase() !== this.gateway.code) {
      throw new NotFoundError(
        'PAYMENT_GATEWAY_NOT_FOUND',
        'Không hỗ trợ cổng thanh toán này',
        { gateway },
      );
    }
    const event = this.gateway.verifyWebhook(body);
    if (!event) {
      throw new BadRequestError(
        'INVALID_WEBHOOK_SIGNATURE',
        'Chữ ký webhook không hợp lệ',
      );
    }
    const transaction = await this.payments.findByGatewayRef(
      this.gateway.code,
      String(event.orderCode),
    );
    if (!transaction) {
      this.logger.log(
        `Webhook ${this.gateway.code}: bỏ qua orderCode ${event.orderCode} (không có giao dịch)`,
      );
      return;
    }
    if (!event.success) return;
    await this.settle(transaction.id, {
      paid: true,
      amount: event.amount,
      reference: event.reference,
    });
  }

  // ---------- Private ----------

  /** Phạm vi dự án actor xem được giao dịch (controller chỉ cho CUSTOMER, STAFF, ADMIN). */
  private scopeOf(actor: AuthUser): { customerId?: string; staffId?: string } {
    switch (actor.role) {
      case 'ADMIN':
        return {};
      case 'STAFF':
        return { staffId: actor.id };
      case 'CUSTOMER':
        return { customerId: actor.id };
      default:
        throw new ForbiddenError(
          'FORBIDDEN',
          'Không có quyền xem lịch sử giao dịch',
        );
    }
  }

  /** Tra trạng thái đơn trên cổng và ghi nhận; `cancelIfPending` → hủy link chưa trả (khi tạo link mới). */
  private async syncWithGateway(
    transaction: PaymentTransaction,
    options: { cancelIfPending: boolean },
  ): Promise<void> {
    const orderCode = Number(transaction.gatewayTxnRef);
    const info = await this.gateway.getPayment(orderCode);
    if (info.status === 'PAID') {
      await this.settle(transaction.id, {
        paid: true,
        amount: info.amountPaid,
        reference: null,
      });
    } else if (info.status === 'CANCELLED' || info.status === 'EXPIRED') {
      await this.settle(transaction.id, {
        paid: false,
        reason: `PayOS: ${info.status}`,
      });
    } else if (options.cancelIfPending) {
      await this.gateway.cancelPaymentLink(orderCode, REPLACED_REASON);
      await this.settle(transaction.id, {
        paid: false,
        reason: REPLACED_REASON,
      });
    }
  }

  /**
   * Ghi kết quả giao dịch (idempotent): chỉ xử lý giao dịch PENDING. Đã trả đúng số tiền → SUCCESS + đợt PAID
   * (cùng transaction); sai số tiền → FAILED. Commit xong email báo Staff phụ trách.
   */
  private async settle(
    transactionId: string,
    outcome: PaymentOutcome,
  ): Promise<void> {
    const now = this.clock.now();
    const paid = await this.uow.run(async () => {
      const transaction = await this.payments.findByIdForUpdate(transactionId);
      if (!transaction?.isPending()) return null;

      if (!outcome.paid) {
        transaction.fail(now, outcome.reason);
        await this.payments.saveStatus(transaction);
        return null;
      }
      if (!new Decimal(transaction.amount).equals(outcome.amount)) {
        transaction.fail(
          now,
          `Số tiền nhận ${outcome.amount} khác số tiền đợt ${transaction.amount}, cần Staff kiểm tra`,
        );
        await this.payments.saveStatus(transaction);
        return null;
      }
      const context = await this.contracts.markMilestonePaid(
        transaction.milestoneId,
        now,
      );
      const reference = outcome.reference
        ? `Mã giao dịch ngân hàng: ${outcome.reference}`
        : null;
      transaction.succeed(
        now,
        context
          ? reference
          : [
              reference,
              'Đợt đã được thanh toán trước đó, cần Staff kiểm tra hoàn tiền',
            ]
              .filter(Boolean)
              .join('. '),
      );
      await this.payments.saveStatus(transaction);
      return context;
    });
    if (paid) {
      await this.notifyStaff(paid);
      await this.notifyLead(paid);
    }
  }

  /** Giao dịch PENDING với orderCode mới (thử lại khi trùng). */
  private async createPendingTransaction(
    milestoneId: string,
    amount: string,
    payerId: string,
  ): Promise<PaymentTransaction> {
    for (let attempt = 0; attempt < ORDER_CODE_MAX_ATTEMPTS; attempt++) {
      const created = await this.payments.create({
        milestoneId,
        type: 'PAYMENT',
        amount,
        payerId,
        gateway: this.gateway.code,
        gatewayTxnRef: String(this.generateOrderCode()),
        status: 'PENDING',
      });
      if (created) return created;
    }
    throw new ConflictError(
      'ORDER_CODE_GENERATION_FAILED',
      'Không sinh được mã đơn thanh toán, vui lòng thử lại',
    );
  }

  /** Số nguyên ~15 chữ số (< 2^53): mili giây hiện tại × 100 + số ngẫu nhiên. */
  private generateOrderCode(): number {
    return this.clock.now().getTime() * 100 + randomInt(100);
  }

  private async notifyStaff(context: MilestoneContext): Promise<void> {
    const staff = await this.users.findById(context.project.staffId);
    if (!staff) return;
    const mail = paymentReceivedEmail({
      fullName: staff.fullName,
      contractNo: context.contract.contractNo,
      projectTitle: context.project.title,
      milestoneName: context.milestone.name,
      amount: formatVnd(context.milestone.amount),
    });
    try {
      await this.mailer.send({ to: staff.email, ...mail });
    } catch (error) {
      this.logger.error(
        `Không gửi được email "${mail.subject}" cho user ${staff.id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }

  /** Đợt mở bước tiếp theo của Lead (`LEAD_NEXT_STEP`); đợt cuối → dự án xong, không email Lead. */
  private async notifyLead(context: MilestoneContext): Promise<void> {
    const next = LEAD_NEXT_STEP[context.milestone.stageType];
    if (!next) return;
    await this.notifications.notifyLead(context.project, {
      headline: `Khách hàng đã thanh toán đợt ${context.milestone.name}`,
      next,
    });
  }

  /** Lỗi gọi cổng (mạng, cổng trả lỗi) → 503; lỗi domain giữ nguyên. */
  private async callGateway(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (error) {
      if (error instanceof DomainError) throw error;
      this.logger.error(
        'Lỗi gọi cổng thanh toán',
        error instanceof Error ? error.stack : String(error),
      );
      throw this.gatewayError();
    }
  }

  /** @throws ServiceUnavailableError `PAYMENT_GATEWAY_NOT_CONFIGURED` */
  private assertGatewayConfigured(): void {
    if (!this.gateway.isConfigured()) {
      throw new ServiceUnavailableError(
        'PAYMENT_GATEWAY_NOT_CONFIGURED',
        'Cổng thanh toán PayOS chưa được cấu hình',
      );
    }
  }

  private gatewayError(): ServiceUnavailableError {
    return new ServiceUnavailableError(
      'PAYMENT_GATEWAY_ERROR',
      'Cổng thanh toán đang lỗi, vui lòng thử lại sau',
    );
  }

  private async getTransactionOrThrow(id: string): Promise<PaymentTransaction> {
    const transaction = await this.payments.findById(id);
    if (!transaction) throw this.transactionNotFound(id);
    return transaction;
  }

  private transactionNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'PAYMENT_TRANSACTION_NOT_FOUND',
      'Không tìm thấy giao dịch thanh toán',
      { transactionId: id },
    );
  }

  // ---------- thống kê (dashboard Admin) ----------

  /**
   * Thực thu = tổng PAYMENT − tổng REFUND của giao dịch SUCCESS: toàn bộ, từ `since` (theo `completed_at`),
   * và theo tháng ("YYYY-MM" ở múi giờ `timeZone`) từ `monthsFrom` (tháng không có giao dịch thì vắng mặt).
   * Tiền là chuỗi VND 2 chữ số thập phân.
   */
  async getCollectedStats(
    since: Date,
    monthsFrom: Date,
    timeZone: string,
  ): Promise<{
    collected: string;
    collectedSince: string;
    byMonth: Record<string, string>;
  }> {
    const [all, recent, monthly] = await Promise.all([
      this.payments.sumSuccessfulByType(),
      this.payments.sumSuccessfulByType(since),
      this.payments.sumSuccessfulByMonthAndType(monthsFrom, timeZone),
    ]);
    const byMonth = new Map<string, Decimal>();
    for (const row of monthly) {
      const signed = new Decimal(row.total).times(
        row.type === 'REFUND' ? -1 : 1,
      );
      byMonth.set(
        row.month,
        (byMonth.get(row.month) ?? new Decimal(0)).plus(signed),
      );
    }
    return {
      collected: this.netCollected(all),
      collectedSince: this.netCollected(recent),
      byMonth: Object.fromEntries(
        [...byMonth].map(([month, amount]) => [month, amount.toFixed(2)]),
      ),
    };
  }

  /** PAYMENT − REFUND, chuỗi 2 chữ số thập phân. */
  private netCollected(
    totals: Partial<Record<PaymentTransactionType, string>>,
  ): string {
    return new Decimal(totals.PAYMENT ?? 0)
      .minus(totals.REFUND ?? 0)
      .toFixed(2);
  }
}
