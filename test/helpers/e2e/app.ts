import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { DataSource } from 'typeorm';
import type { RoleCode } from '../../../src/common/auth/role-code.js';
import { AI_CHAT_MODEL } from '../../../src/common/ports/ai-chat-model.js';
import { AI_IMAGE_EDITOR } from '../../../src/common/ports/ai-image-editor.js';
import { CLOCK } from '../../../src/common/ports/clock.js';
import { CONTRACT_PDF_RENDERER } from '../../../src/common/ports/contract-pdf-renderer.js';
import { FILE_STORAGE } from '../../../src/common/ports/file-storage.js';
import { IMAGE_PREVIEW_RENDERER } from '../../../src/common/ports/image-preview-renderer.js';
import { MAILER } from '../../../src/common/ports/mailer.js';
import { PASSWORD_HASHER } from '../../../src/common/ports/password-hasher.js';
import { PAYMENT_GATEWAY } from '../../../src/common/ports/payment-gateway.js';
import { QUOTATION_PDF_RENDERER } from '../../../src/common/ports/quotation-pdf-renderer.js';
import { TEXT_EMBEDDER } from '../../../src/common/ports/text-embedder.js';
import {
  FakeAiChatModel,
  FakeAiImageEditor,
  FakeClock,
  FakeContractPdfRenderer,
  FakeImagePreviewRenderer,
  FakeMailer,
  FakePasswordHasher,
  FakePaymentGateway,
  FakeQuotationPdfRenderer,
  FakeTextEmbedder,
  InMemoryFileStorage,
} from '../fakes.js';
import {
  createE2eDataSource,
  resetDatabase,
  seedCredentials,
} from './database.js';
import { applyE2eEnv } from './env.js';

/**
 * Đồng hồ e2e chạy theo giờ thật (FakeClock của unit test đứng yên): các mốc app ghi bằng Clock phải cùng nhịp với
 * `now()` / `created_at` của DB và mã đơn PayOS sinh theo mili giây. `set` / `advance` dời một độ lệch cố định.
 */
class RunningClock extends FakeClock {
  private offsetMs = 0;

  override now(): Date {
    return new Date(Date.now() + this.offsetMs);
  }

  override set(at: Date | string): void {
    this.offsetMs = new Date(at).getTime() - Date.now();
  }

  override advance(ms: number): void {
    this.offsetMs += ms;
  }
}

export interface E2eFakes {
  mailer: FakeMailer;
  storage: InMemoryFileStorage;
  payments: FakePaymentGateway;
  ai: FakeAiChatModel;
  imageEditor: FakeAiImageEditor;
  embedder: FakeTextEmbedder;
  /** Chạy theo giờ hệ thống; dời giờ bằng `clock.set(...)` / `clock.advance(...)`. */
  clock: FakeClock;
  contractPdf: FakeContractPdfRenderer;
  quotationPdf: FakeQuotationPdfRenderer;
  imagePreview: FakeImagePreviewRenderer;
}

export interface E2eContext {
  app: INestApplication;
  /** `supertest` trên HTTP server của app. */
  http: () => ReturnType<typeof request>;
  db: DataSource;
  fakes: E2eFakes;
  /** Đăng nhập tài khoản seed của role, trả access token (cache theo role). */
  login(role: RoleCode): Promise<string>;
  /** Đăng nhập bằng email / mật khẩu bất kỳ. */
  loginAs(email: string, password: string): Promise<string>;
  close(): Promise<void>;
}

/**
 * Dựng app Nest thật nối PostgreSQL test: truncate + seed tối thiểu, thay mọi port ra ngoài bằng fake.
 *
 * ```ts
 * let ctx: E2eContext;
 * beforeAll(async () => { ctx = await createE2eApp(); });
 * afterAll(() => ctx.close());
 * ```
 */
export interface E2eOptions {
  /**
   * Dùng bộ băm mật khẩu thật (bcrypt) thay cho FakePasswordHasher, cho test bảo mật dữ liệu. Tài khoản seed được băm
   * bằng hasher giả nên không đăng nhập được trong chế độ này: chỉ dùng tài khoản tạo mới trong test.
   */
  realPasswordHasher?: boolean;
}

export async function createE2eApp(options: E2eOptions = {}): Promise<E2eContext> {
  applyE2eEnv();
  const db = createE2eDataSource();
  await db.initialize();
  await resetDatabase(db);

  const fakes: E2eFakes = {
    mailer: new FakeMailer(),
    storage: new InMemoryFileStorage(),
    payments: new FakePaymentGateway(),
    ai: new FakeAiChatModel(),
    imageEditor: new FakeAiImageEditor(),
    embedder: new FakeTextEmbedder(),
    clock: new RunningClock(),
    contractPdf: new FakeContractPdfRenderer(),
    quotationPdf: new FakeQuotationPdfRenderer(),
    imagePreview: new FakeImagePreviewRenderer(),
  };

  // Import sau khi đặt biến môi trường: ConfigModule.forRoot validate lúc nạp module.
  const { AppModule } = await import('../../../src/app.module.js');
  let builder = Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(MAILER)
    .useValue(fakes.mailer)
    .overrideProvider(FILE_STORAGE)
    .useValue(fakes.storage)
    .overrideProvider(PAYMENT_GATEWAY)
    .useValue(fakes.payments)
    .overrideProvider(AI_CHAT_MODEL)
    .useValue(fakes.ai)
    .overrideProvider(AI_IMAGE_EDITOR)
    .useValue(fakes.imageEditor)
    .overrideProvider(TEXT_EMBEDDER)
    .useValue(fakes.embedder)
    .overrideProvider(CLOCK)
    .useValue(fakes.clock)
    .overrideProvider(CONTRACT_PDF_RENDERER)
    .useValue(fakes.contractPdf)
    .overrideProvider(QUOTATION_PDF_RENDERER)
    .useValue(fakes.quotationPdf)
    .overrideProvider(IMAGE_PREVIEW_RENDERER)
    .useValue(fakes.imagePreview);
  if (!options.realPasswordHasher) {
    builder = builder.overrideProvider(PASSWORD_HASHER).useValue(new FakePasswordHasher());
  }
  const moduleRef = await builder.compile();

  const app = moduleRef.createNestApplication({ logger: ['error'] });
  await app.init();
  // Lắng nghe một cổng ngẫu nhiên suốt file test: supertest dùng server đang chạy thay vì mở/đóng server tạm
  // cho từng request (request lồng nhau, vd đăng nhập lấy token trong lúc dựng request khác, không đóng server của nhau).
  await app.listen(0, '127.0.0.1');

  const http = () => request(app.getHttpServer());
  const tokens = new Map<string, string>();

  const loginAs = async (email: string, password: string) => {
    const res = await http()
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return (res.body as { accessToken: string }).accessToken;
  };

  return {
    app,
    http,
    db,
    fakes,
    loginAs,
    async login(role) {
      const cached = tokens.get(role);
      if (cached) return cached;
      const { email, password } = seedCredentials()[role];
      const token = await loginAs(email, password);
      tokens.set(role, token);
      return token;
    },
    async close() {
      await app.close();
      await db.destroy();
    },
  };
}
