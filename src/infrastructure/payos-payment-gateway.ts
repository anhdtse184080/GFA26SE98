import { createHmac, timingSafeEqual } from 'node:crypto';
import type {
  CreatePaymentLinkInput,
  PaymentGateway,
  PaymentInfo,
  PaymentLink,
  PaymentWebhookEvent,
} from '../common/ports/payment-gateway.js';

export interface PayosConfig {
  clientId: string;
  apiKey: string;
  checksumKey: string;
}

const BASE_URL = 'https://api-merchant.payos.vn';
const REQUEST_TIMEOUT_MS = 15_000;
const SUCCESS_CODE = '00';

interface PayosResponse<T> {
  code: string;
  desc: string;
  data: T | null;
}

/**
 * PayOS qua REST (https://payos.vn/docs/api/), không dùng SDK.
 * - Header `x-client-id`, `x-api-key`; thành công khi `code = "00"`.
 * - Chữ ký: HMAC-SHA256 (hex) bằng Checksum Key.
 *   Tạo link: `amount=..&cancelUrl=..&description=..&orderCode=..&returnUrl=..`.
 *   Webhook: các key của `data` sắp A→Z, `key=value` nối `&`; null/undefined → rỗng; mảng/object → JSON.
 * `config = null` (chưa khai báo khóa trong `.env`) → `isConfigured() = false`, mọi lời gọi ném lỗi.
 */
export class PayosPaymentGateway implements PaymentGateway {
  readonly code = 'PAYOS' as const;

  constructor(private readonly config: PayosConfig | null) {}

  isConfigured(): boolean {
    return this.config !== null;
  }

  async createPaymentLink(input: CreatePaymentLinkInput): Promise<PaymentLink> {
    const signature = this.sign(
      `amount=${input.amount}&cancelUrl=${input.cancelUrl}&description=${input.description}` +
        `&orderCode=${input.orderCode}&returnUrl=${input.returnUrl}`,
    );
    const data = await this.request<{
      checkoutUrl: string;
      qrCode: string;
      paymentLinkId: string;
    }>('POST', '/v2/payment-requests', {
      orderCode: input.orderCode,
      amount: input.amount,
      description: input.description,
      returnUrl: input.returnUrl,
      cancelUrl: input.cancelUrl,
      expiredAt: Math.floor(input.expiredAt.getTime() / 1000),
      buyerName: input.buyerName,
      buyerEmail: input.buyerEmail,
      signature,
    });
    return {
      checkoutUrl: data.checkoutUrl,
      qrCode: data.qrCode,
      paymentLinkId: data.paymentLinkId,
    };
  }

  async getPayment(orderCode: number): Promise<PaymentInfo> {
    const data = await this.request<{
      status: string;
      amount: number;
      amountPaid: number;
    }>('GET', `/v2/payment-requests/${orderCode}`);
    return {
      status: data.status,
      amount: data.amount,
      amountPaid: data.amountPaid,
    };
  }

  async cancelPaymentLink(orderCode: number, reason: string): Promise<void> {
    await this.request('POST', `/v2/payment-requests/${orderCode}/cancel`, {
      cancellationReason: reason,
    });
  }

  verifyWebhook(body: unknown): PaymentWebhookEvent | null {
    if (!this.config || !isRecord(body)) return null;
    const { data, signature } = body;
    if (!isRecord(data) || typeof signature !== 'string') return null;

    const expected = this.sign(
      Object.keys(data)
        .sort()
        .map((key) => `${key}=${toSignValue(data[key])}`)
        .join('&'),
    );
    const given = Buffer.from(signature, 'utf8');
    const computed = Buffer.from(expected, 'utf8');
    if (given.length !== computed.length || !timingSafeEqual(given, computed)) {
      return null;
    }

    const orderCode = Number(data.orderCode);
    const amount = Number(data.amount);
    if (!Number.isSafeInteger(orderCode) || !Number.isFinite(amount)) {
      return null;
    }
    return {
      orderCode,
      amount,
      success: data.code === SUCCESS_CODE,
      reference: typeof data.reference === 'string' ? data.reference : null,
    };
  }

  // ---------- Private ----------

  private sign(message: string): string {
    return createHmac('sha256', this.requireConfig().checksumKey)
      .update(message)
      .digest('hex');
  }

  private requireConfig(): PayosConfig {
    if (!this.config) {
      throw new Error(
        'PayOS chưa được cấu hình (PAYOS_CLIENT_ID, PAYOS_API_KEY, PAYOS_CHECKSUM_KEY)',
      );
    }
    return this.config;
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<T> {
    const config = this.requireConfig();
    const response = await fetch(`${BASE_URL}${path}`, {
      method,
      headers: {
        'x-client-id': config.clientId,
        'x-api-key': config.apiKey,
        'content-type': 'application/json',
      },
      ...(method === 'POST' ? { body: JSON.stringify(body ?? {}) } : {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const text = await response.text();
    let payload: PayosResponse<T> | null = null;
    try {
      payload = JSON.parse(text) as PayosResponse<T>;
    } catch {
      payload = null;
    }
    if (
      !response.ok ||
      !payload ||
      payload.code !== SUCCESS_CODE ||
      !payload.data
    ) {
      throw new Error(
        `PayOS ${method} ${path} lỗi: HTTP ${response.status}, code=${payload?.code ?? '-'}, desc=${payload?.desc ?? text.slice(0, 200)}`,
      );
    }
    return payload.data;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Giá trị trong chuỗi ký webhook (theo tài liệu PayOS). */
function toSignValue(value: unknown): string {
  if (
    value === null ||
    value === undefined ||
    value === 'null' ||
    value === 'undefined'
  ) {
    return '';
  }
  if (Array.isArray(value)) {
    return JSON.stringify(
      value.map((item) => (isRecord(item) ? sortKeys(item) : item)),
    );
  }
  if (isRecord(value)) return JSON.stringify(sortKeys(value));
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return JSON.stringify(value) ?? '';
}

function sortKeys(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, value[key]]),
  );
}
