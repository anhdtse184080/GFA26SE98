export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');

/** Giá trị `payment_transactions.gateway` của implementation hiện tại. */
export type PaymentGatewayCode = 'PAYOS';

export interface CreatePaymentLinkInput {
  /** Mã đơn duy nhất, số nguyên dương ≤ 2^53 - 1 (lưu ở `payment_transactions.gateway_txn_ref`). */
  orderCode: number;
  /** VND, số nguyên. */
  amount: number;
  /** Nội dung chuyển khoản, tối đa 9 ký tự (tài khoản ngân hàng không liên kết qua cổng). */
  description: string;
  returnUrl: string;
  cancelUrl: string;
  expiredAt: Date;
  buyerName?: string;
  buyerEmail?: string;
}

export interface PaymentLink {
  checkoutUrl: string;
  /** Chuỗi VietQR để frontend tự vẽ mã QR. */
  qrCode: string;
  paymentLinkId: string;
}

/** Trạng thái đơn trên cổng: `PAID`, `PENDING`, `PROCESSING`, `CANCELLED`, `EXPIRED`… */
export interface PaymentInfo {
  status: string;
  amount: number;
  amountPaid: number;
}

/** Dữ liệu webhook đã kiểm chữ ký. */
export interface PaymentWebhookEvent {
  orderCode: number;
  amount: number;
  /** Giao dịch thành công (`data.code = "00"`). */
  success: boolean;
  /** Mã giao dịch ngân hàng. */
  reference: string | null;
}

/**
 * Cổng thanh toán (PayOS). Lỗi mạng / cổng trả lỗi → ném `Error` thường; service đổi sang lỗi domain.
 */
export interface PaymentGateway {
  readonly code: PaymentGatewayCode;
  /** Đã cấu hình khóa API (thiếu thì không tạo được link). */
  isConfigured(): boolean;
  createPaymentLink(input: CreatePaymentLinkInput): Promise<PaymentLink>;
  getPayment(orderCode: number): Promise<PaymentInfo>;
  cancelPaymentLink(orderCode: number, reason: string): Promise<void>;
  /** Kiểm chữ ký webhook; sai chữ ký / sai cấu trúc → `null`. */
  verifyWebhook(body: unknown): PaymentWebhookEvent | null;
}
