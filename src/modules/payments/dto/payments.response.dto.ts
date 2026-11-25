import type { Paginated } from '../../../common/pagination/paginated.js';
import type { MilestoneStageType } from '../../contracts/entities/payment-milestone.entity.js';
import type {
  PaymentGatewayName,
  PaymentTransaction,
  PaymentTransactionStatus,
  PaymentTransactionType,
} from '../entities/payment-transaction.entity.js';
import type { CreatedPayment } from '../payments.service.js';

export class PaymentTransactionResponseDto {
  id: string;
  milestoneId: string;
  type: PaymentTransactionType;
  /** VND, dạng string 2 chữ số thập phân (vd "2000000.00") */
  amount: string;
  gateway: PaymentGatewayName;
  /** Mã đơn trên cổng (PayOS `orderCode`). */
  gatewayTxnRef: string | null;
  status: PaymentTransactionStatus;
  note: string | null;
  createdAt: Date;
  completedAt: Date | null;

  static from(t: PaymentTransaction): PaymentTransactionResponseDto {
    return Object.assign(new PaymentTransactionResponseDto(), {
      id: t.id,
      milestoneId: t.milestoneId,
      type: t.type,
      amount: t.amount,
      gateway: t.gateway,
      gatewayTxnRef: t.gatewayTxnRef,
      status: t.status,
      note: t.note,
      createdAt: t.createdAt,
      completedAt: t.completedAt,
    });
  }
}

/** Một dòng lịch sử giao dịch: giao dịch kèm đợt, hợp đồng, dự án, người trả. */
export class PaymentTransactionHistoryItemDto extends PaymentTransactionResponseDto {
  milestone: {
    id: string;
    seqNo: number;
    name: string;
    stageType: MilestoneStageType;
  };
  contract: { id: string; contractNo: string } | null;
  project: { id: string; code: string; title: string } | null;
  payer: { id: string; fullName: string } | null;

  static fromHistory(t: PaymentTransaction): PaymentTransactionHistoryItemDto {
    const m = t.milestone;
    const c = m?.contract;
    const p = c?.project;
    return Object.assign(
      new PaymentTransactionHistoryItemDto(),
      PaymentTransactionResponseDto.from(t),
      {
        milestone: {
          id: t.milestoneId,
          seqNo: m?.seqNo ?? 0,
          name: m?.name ?? '',
          stageType: m?.stageType ?? 'DEPOSIT',
        },
        contract: c ? { id: c.id, contractNo: c.contractNo } : null,
        project: p ? { id: p.id, code: p.code, title: p.title } : null,
        payer: t.payer ? { id: t.payer.id, fullName: t.payer.fullName } : null,
      },
    );
  }
}

/** Lịch sử giao dịch của một hợp đồng. */
export class ContractPaymentTransactionsResponseDto {
  items: PaymentTransactionHistoryItemDto[];

  static from(
    items: PaymentTransaction[],
  ): ContractPaymentTransactionsResponseDto {
    return Object.assign(new ContractPaymentTransactionsResponseDto(), {
      items: items.map((t) => PaymentTransactionHistoryItemDto.fromHistory(t)),
    });
  }
}

/** Trang lịch sử giao dịch. */
export class PaymentTransactionHistoryPageDto
  implements Paginated<PaymentTransactionHistoryItemDto>
{
  items: PaymentTransactionHistoryItemDto[];
  page: number;
  limit: number;
  total: number;

  static from(
    page: Paginated<PaymentTransaction>,
  ): PaymentTransactionHistoryPageDto {
    return Object.assign(new PaymentTransactionHistoryPageDto(), {
      ...page,
      items: page.items.map((t) =>
        PaymentTransactionHistoryItemDto.fromHistory(t),
      ),
    });
  }
}

/** Link thanh toán PayOS vừa tạo. */
export class PaymentLinkResponseDto {
  transaction: PaymentTransactionResponseDto;
  /** Trang thanh toán của PayOS (mở tab mới / redirect). */
  checkoutUrl: string;
  /** Chuỗi VietQR, frontend tự vẽ mã QR. */
  qrCode: string;
  expiresAt: Date;

  static from(payment: CreatedPayment): PaymentLinkResponseDto {
    return Object.assign(new PaymentLinkResponseDto(), {
      transaction: PaymentTransactionResponseDto.from(payment.transaction),
      checkoutUrl: payment.checkoutUrl,
      qrCode: payment.qrCode,
      expiresAt: payment.expiresAt,
    });
  }
}

/** Phản hồi webhook cho cổng (2xx = đã nhận). */
export class PaymentWebhookResponseDto {
  success: boolean;
}
