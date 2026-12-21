import { createHmac } from 'node:crypto';
import type {
  AiChatChunk,
  AiChatModel,
  AiChatTurnInput,
} from '../../src/common/ports/ai-chat-model.js';
import type {
  AiImageEditInput,
  AiImageEditor,
  AiImageEditResult,
} from '../../src/common/ports/ai-image-editor.js';
import type { Clock } from '../../src/common/ports/clock.js';
import type {
  ContractPdfRenderer,
  SignatureCertificateData,
} from '../../src/common/ports/contract-pdf-renderer.js';
import type { FileStorage } from '../../src/common/ports/file-storage.js';
import type {
  ImagePreviewOptions,
  ImagePreviewRenderer,
} from '../../src/common/ports/image-preview-renderer.js';
import type { MailMessage, Mailer } from '../../src/common/ports/mailer.js';
import type { PasswordHasher } from '../../src/common/ports/password-hasher.js';
import type {
  CreatePaymentLinkInput,
  PaymentGateway,
  PaymentInfo,
  PaymentLink,
  PaymentWebhookEvent,
} from '../../src/common/ports/payment-gateway.js';
import type {
  QuotationPdfData,
  QuotationPdfRenderer,
} from '../../src/common/ports/quotation-pdf-renderer.js';
import {
  EMBEDDING_DIMENSIONS,
  type TextEmbedder,
} from '../../src/common/ports/text-embedder.js';

// ---------------------------------------------------------------------------
// Clock
// ---------------------------------------------------------------------------

/** Clock đặt được giờ. Mặc định 2026-12-01T03:00:00Z (10:00 giờ Việt Nam). */
export class FakeClock implements Clock {
  private current: Date;

  constructor(start: Date | string = '2026-12-01T03:00:00.000Z') {
    this.current = new Date(start);
  }

  now(): Date {
    return new Date(this.current.getTime());
  }

  set(at: Date | string): void {
    this.current = new Date(at);
  }

  advance(ms: number): void {
    this.current = new Date(this.current.getTime() + ms);
  }

  advanceMinutes(minutes: number): void {
    this.advance(minutes * 60_000);
  }

  advanceDays(days: number): void {
    this.advance(days * 86_400_000);
  }
}

// ---------------------------------------------------------------------------
// Mailer
// ---------------------------------------------------------------------------

/** Lưu email đã gửi vào mảng `sent`. `failNext()` làm lần gửi kế tiếp ném lỗi. */
export class FakeMailer implements Mailer {
  readonly sent: MailMessage[] = [];
  private failures = 0;

  send(message: MailMessage): Promise<void> {
    if (this.failures > 0) {
      this.failures -= 1;
      return Promise.reject(new Error('SMTP giả lỗi'));
    }
    this.sent.push(message);
    return Promise.resolve();
  }

  failNext(times = 1): void {
    this.failures = times;
  }

  sentTo(email: string): MailMessage[] {
    return this.sent.filter((m) => m.to === email);
  }

  last(): MailMessage | undefined {
    return this.sent.at(-1);
  }

  /** Lấy mã OTP 6 số trong email gần nhất gửi tới `email`. */
  lastOtpFor(email: string): string | null {
    const mail = this.sentTo(email).at(-1);
    if (!mail) return null;
    // Ưu tiên số ngay sau nhãn "OTP" (thư ký hợp đồng có số hợp đồng chứa 6 chữ số đứng trước mã).
    return (
      mail.text.match(/OTP[^\d\n]{0,20}(\d{6})\b/)?.[1] ??
      mail.text.match(/\b\d{6}\b/)?.[0] ??
      null
    );
  }

  clear(): void {
    this.sent.length = 0;
  }
}

// ---------------------------------------------------------------------------
// FileStorage
// ---------------------------------------------------------------------------

/** Lưu file trong bộ nhớ (Map khóa → nội dung). */
export class InMemoryFileStorage implements FileStorage {
  readonly files = new Map<string, { data: Buffer; contentType: string }>();
  private failSave = false;

  save(key: string, data: Buffer, contentType: string): Promise<void> {
    if (this.failSave) {
      this.failSave = false;
      return Promise.reject(new Error('Storage giả lỗi'));
    }
    this.files.set(key, { data: Buffer.from(data), contentType });
    return Promise.resolve();
  }

  read(key: string): Promise<Buffer | null> {
    const file = this.files.get(key);
    return Promise.resolve(file ? Buffer.from(file.data) : null);
  }

  delete(key: string): Promise<void> {
    this.files.delete(key);
    return Promise.resolve();
  }

  /** Lần `save` kế tiếp ném lỗi. */
  failNextSave(): void {
    this.failSave = true;
  }

  has(key: string): boolean {
    return this.files.has(key);
  }

  keys(): string[] {
    return [...this.files.keys()];
  }
}

// ---------------------------------------------------------------------------
// PasswordHasher
// ---------------------------------------------------------------------------

/** Hash giả, đọc được: `hashed:<plain>`. Nhanh hơn bcrypt rất nhiều. */
export class FakePasswordHasher implements PasswordHasher {
  hash(plain: string): Promise<string> {
    return Promise.resolve(`hashed:${plain}`);
  }

  compare(plain: string, hash: string): Promise<boolean> {
    return Promise.resolve(hash === `hashed:${plain}`);
  }
}

// ---------------------------------------------------------------------------
// PaymentGateway (PayOS giả)
// ---------------------------------------------------------------------------

export const FAKE_PAYOS_CHECKSUM_KEY = 'fake-payos-checksum-key';

/**
 * PayOS giả: tạo link giả, lưu đơn trong bộ nhớ, ký / kiểm chữ ký webhook đúng thuật toán PayOS
 * (HMAC-SHA256 trên `key=value` sắp theo khóa, nối bằng `&`).
 */
export class FakePaymentGateway implements PaymentGateway {
  readonly code = 'PAYOS' as const;
  configured = true;
  /** `true` → `createPaymentLink` / `getPayment` ném lỗi (mô phỏng cổng lỗi). */
  failing = false;
  readonly links: CreatePaymentLinkInput[] = [];
  readonly cancelled: { orderCode: number; reason: string }[] = [];
  readonly payments = new Map<number, PaymentInfo>();

  constructor(private readonly checksumKey = FAKE_PAYOS_CHECKSUM_KEY) {}

  isConfigured(): boolean {
    return this.configured;
  }

  createPaymentLink(input: CreatePaymentLinkInput): Promise<PaymentLink> {
    if (this.failing) return Promise.reject(new Error('PayOS giả lỗi'));
    this.links.push(input);
    this.payments.set(input.orderCode, {
      status: 'PENDING',
      amount: input.amount,
      amountPaid: 0,
    });
    return Promise.resolve({
      checkoutUrl: `https://pay.example.test/checkout/${input.orderCode}`,
      qrCode: `QR-${input.orderCode}`,
      paymentLinkId: `plink-${input.orderCode}`,
    });
  }

  getPayment(orderCode: number): Promise<PaymentInfo> {
    if (this.failing) return Promise.reject(new Error('PayOS giả lỗi'));
    const info = this.payments.get(orderCode);
    if (!info) return Promise.reject(new Error('Không có đơn'));
    return Promise.resolve({ ...info });
  }

  cancelPaymentLink(orderCode: number, reason: string): Promise<void> {
    this.cancelled.push({ orderCode, reason });
    const info = this.payments.get(orderCode);
    if (info) info.status = 'CANCELLED';
    return Promise.resolve();
  }

  /** Đánh dấu đơn đã trả trên cổng (cho đối soát `getPayment`). */
  markPaid(orderCode: number): void {
    const info = this.payments.get(orderCode);
    if (info) {
      info.status = 'PAID';
      info.amountPaid = info.amount;
    }
  }

  verifyWebhook(body: unknown): PaymentWebhookEvent | null {
    if (!isRecord(body)) return null;
    const { data, signature } = body;
    if (!isRecord(data) || typeof signature !== 'string') return null;
    if (signature !== this.signData(data)) return null;
    const orderCode = Number(data.orderCode);
    const amount = Number(data.amount);
    if (!Number.isSafeInteger(orderCode) || !Number.isFinite(amount)) {
      return null;
    }
    return {
      orderCode,
      amount,
      success: data.code === '00',
      reference: typeof data.reference === 'string' ? data.reference : null,
    };
  }

  /** Chữ ký đúng cho `data`. */
  signData(data: Record<string, unknown>): string {
    const message = Object.keys(data)
      .sort()
      .map((key) => `${key}=${toSignValue(data[key])}`)
      .join('&');
    return createHmac('sha256', this.checksumKey).update(message).digest('hex');
  }

  /** Body webhook PayOS có chữ ký hợp lệ (`valid = false` → chữ ký sai). */
  buildWebhook(
    input: {
      orderCode: number;
      amount: number;
      success?: boolean;
      reference?: string;
    },
    valid = true,
  ): Record<string, unknown> {
    const data: Record<string, unknown> = {
      orderCode: input.orderCode,
      amount: input.amount,
      description: 'TT',
      accountNumber: '0000000000',
      reference: input.reference ?? `REF${input.orderCode}`,
      transactionDateTime: '2026-12-01 10:00:00',
      currency: 'VND',
      paymentLinkId: `plink-${input.orderCode}`,
      code: input.success === false ? '01' : '00',
      desc: input.success === false ? 'failed' : 'success',
    };
    const signature = valid ? this.signData(data) : '0'.repeat(64);
    return {
      code: '00',
      desc: 'success',
      success: true,
      data,
      signature,
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toSignValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value as string | number | boolean);
}

// ---------------------------------------------------------------------------
// AI provider
// ---------------------------------------------------------------------------

export type FakeAiMode = 'fixed' | 'error' | 'slow';

/**
 * Model chat giả. `fixed`: trả `reply` cố định (stream theo từng từ) + `done`.
 * `error`: ném lỗi ngay. `slow`: chờ `delayMs` trước mỗi phần (tôn trọng `signal`).
 * `toolCalls`: các tool-call trả ở lượt đầu (lượt sau trả text).
 */
export class FakeAiChatModel implements AiChatModel {
  readonly provider = 'fake';
  readonly modelName = 'fake-model';
  configured = true;
  mode: FakeAiMode = 'fixed';
  reply = 'Đây là câu trả lời mẫu.';
  delayMs = 50;
  toolCalls: { callId: string; name: string; argumentsJson: string }[] = [];
  readonly turns: AiChatTurnInput[] = [];

  isConfigured(): boolean {
    return this.configured;
  }

  async *streamTurn(input: AiChatTurnInput): AsyncIterable<AiChatChunk> {
    this.turns.push(input);
    if (this.mode === 'error') throw new Error('AI provider giả lỗi');
    const firstTurn = input.previousTurnId === null;
    if (firstTurn && this.toolCalls.length > 0) {
      for (const call of this.toolCalls) {
        await this.pause(input.signal);
        yield { type: 'tool-call', ...call };
      }
    } else {
      for (const word of this.reply.split(/(?<= )/)) {
        await this.pause(input.signal);
        yield { type: 'text-delta', text: word };
      }
    }
    yield {
      type: 'done',
      turnId: `turn-${this.turns.length}`,
      inputTokens: 10,
      outputTokens: 20,
      incomplete: false,
    };
  }

  private async pause(signal?: AbortSignal): Promise<void> {
    if (this.mode !== 'slow') return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(resolve, this.delayMs);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        const error = new Error('Aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
  }
}

/** Embedder giả: vector cố định theo độ dài chuỗi (đủ `EMBEDDING_DIMENSIONS` chiều). */
export class FakeTextEmbedder implements TextEmbedder {
  readonly modelName = 'fake-embedding';
  configured = true;
  mode: FakeAiMode = 'fixed';
  readonly calls: string[][] = [];

  isConfigured(): boolean {
    return this.configured;
  }

  async embed(texts: readonly string[]): Promise<number[][]> {
    this.calls.push([...texts]);
    if (this.mode === 'error') throw new Error('Embedder giả lỗi');
    if (this.mode === 'slow') await new Promise((r) => setTimeout(r, 50));
    return texts.map((text) => {
      const v = Array.from({ length: EMBEDDING_DIMENSIONS }, () => 0);
      v[text.length % EMBEDDING_DIMENSIONS] = 1;
      return v;
    });
  }
}

/** Model sửa ảnh giả (v23): trả JPEG giả cố định. `error`: ném lỗi (provider từ chối / lỗi mạng). */
export class FakeAiImageEditor implements AiImageEditor {
  readonly provider = 'fake';
  readonly modelName = 'fake-image-model';
  readonly params = { quality: 'medium', size: 'auto' };
  configured = true;
  mode: FakeAiMode = 'fixed';
  readonly inputs: AiImageEditInput[] = [];

  isConfigured(): boolean {
    return this.configured;
  }

  async edit(input: AiImageEditInput): Promise<AiImageEditResult> {
    this.inputs.push(input);
    if (this.mode === 'error') throw new Error('Model ảnh giả lỗi');
    if (this.mode === 'slow') await new Promise((r) => setTimeout(r, 50));
    return {
      image: Buffer.from('JPEG:edited'),
      mimeType: 'image/jpeg',
      inputTokens: 100,
      outputTokens: 200,
    };
  }
}

// ---------------------------------------------------------------------------
// PDF / ảnh
// ---------------------------------------------------------------------------

/** PDF hợp lệ tối thiểu (bắt đầu bằng `%PDF`). */
export const FAKE_PDF = Buffer.from('%PDF-1.4\n% fake\n%%EOF');

export class FakeContractPdfRenderer implements ContractPdfRenderer {
  readable = true;
  signatureSlots = 1;
  readonly signedWith: SignatureCertificateData[] = [];

  isReadablePdf(): Promise<boolean> {
    return Promise.resolve(this.readable);
  }

  countSignatureSlots(): Promise<number> {
    return Promise.resolve(this.signatureSlots);
  }

  renderSignedContract(
    pdf: Buffer,
    data: SignatureCertificateData,
  ): Promise<Buffer> {
    this.signedWith.push(data);
    return Promise.resolve(
      Buffer.concat([pdf, Buffer.from(`\n%SIGNED ${data.contractNo}`)]),
    );
  }
}

export class FakeQuotationPdfRenderer implements QuotationPdfRenderer {
  readonly rendered: QuotationPdfData[] = [];

  render(data: QuotationPdfData): Promise<Buffer> {
    this.rendered.push(data);
    return Promise.resolve(Buffer.from(`%PDF quotation ${data.quotationNo}`));
  }
}

export class FakeImagePreviewRenderer implements ImagePreviewRenderer {
  readonly calls: ImagePreviewOptions[] = [];

  renderWatermarkedPreview(
    image: Buffer,
    options: ImagePreviewOptions,
  ): Promise<Buffer> {
    this.calls.push(options);
    return Promise.resolve(
      Buffer.concat([Buffer.from('JPEG:'), image.subarray(0, 8)]),
    );
  }

  readonly normalized: { maxEdge: number }[] = [];

  normalizeImage(image: Buffer, options: { maxEdge: number }): Promise<Buffer> {
    this.normalized.push(options);
    return Promise.resolve(
      Buffer.concat([Buffer.from('JPEG:'), image.subarray(0, 8)]),
    );
  }
}
