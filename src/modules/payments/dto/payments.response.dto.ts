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
