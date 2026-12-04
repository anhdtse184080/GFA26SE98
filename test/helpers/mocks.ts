import { type Mock, vi } from 'vitest';
import type { UnitOfWork } from '../../src/database/unit-of-work.js';

type AnyFn = (...args: any[]) => any;

/** Mọi method của `T` thành `vi.fn()` (giữ kiểu tham số / kết quả để `mockResolvedValue` có gợi ý kiểu). */
export type MockOf<T> = T & {
  [K in keyof T]: T[K] extends AnyFn ? Mock<T[K]> & T[K] : T[K];
};

/**
 * Mock cho repository / service: mỗi method khai báo trên prototype của `cls` (kể cả lớp cha) là một `vi.fn()`
 * trả `undefined`. Cấu hình kết quả bằng `repo.findById.mockResolvedValue(...)`.
 *
 * ```ts
 * const users = mockOf(UsersRepository);
 * users.findById.mockResolvedValue(makeUser('ADMIN'));
 * ```
 */
export function mockOf<T>(
  cls: abstract new (...args: any[]) => T,
  overrides: Partial<Record<keyof T, AnyFn>> = {},
): MockOf<T> {
  const mock: Record<string, unknown> = {};
  let proto: object | null = cls.prototype as object;
  while (proto && proto !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(proto)) {
      if (name === 'constructor' || name in mock) continue;
      const descriptor = Object.getOwnPropertyDescriptor(proto, name);
      if (descriptor && typeof descriptor.value === 'function') {
        mock[name] = vi.fn();
      }
    }
    proto = Object.getPrototypeOf(proto) as object | null;
  }
  for (const [name, impl] of Object.entries(overrides)) {
    mock[name] = vi.fn(impl as AnyFn);
  }
  return mock as MockOf<T>;
}

/** Alias cho repository (cùng cách dùng `mockOf`). */
export const mockRepository = mockOf;

/**
 * UnitOfWork giả: chạy callback trực tiếp (không transaction). `runs` đếm số lần mở transaction,
 * `active` cho biết đang ở trong `run` (để kiểm tra "không gọi API ngoài trong transaction").
 */
export class FakeUnitOfWork {
  runs = 0;
  active = false;

  async run<T>(fn: () => Promise<T>): Promise<T> {
    this.runs += 1;
    if (this.active) return fn();
    this.active = true;
    try {
      return await fn();
    } finally {
      this.active = false;
    }
  }
}

export function fakeUnitOfWork(): FakeUnitOfWork & UnitOfWork {
  return new FakeUnitOfWork() as FakeUnitOfWork & UnitOfWork;
}

/** Giá trị mặc định của biến môi trường (khớp `EnvironmentVariables`) cho `ConfigService` giả. */
export const DEFAULT_TEST_ENV: Record<string, unknown> = {
  NODE_ENV: 'test',
  PORT: 3000,
  FRONTEND_URL: 'http://localhost:5173',
  JWT_SECRET: 'test-only-jwt-secret-0123456789abcdef0123',
  JWT_EXPIRES_IN: '15m',
  REFRESH_TOKEN_EXPIRES_IN: '7d',
  MAIL_DRIVER: 'log',
  OTP_TTL_MINUTES: 15,
  INVITE_OTP_TTL_HOURS: 72,
  OTP_MAX_ATTEMPTS: 5,
  OTP_RESEND_COOLDOWN_SECONDS: 60,
  AUTH_THROTTLE_LIMIT: 10,
  AUTH_THROTTLE_TTL_SECONDS: 60,
  AI_GENERATION_LIMIT_DEFAULT: 50,
  OPENAI_CHAT_MODEL: 'fake-model',
  OPENAI_EMBEDDING_MODEL: 'fake-embedding',
  OPENAI_CHAT_INPUT_USD_PER_MTOK: 0,
  OPENAI_CHAT_OUTPUT_USD_PER_MTOK: 0,
  OPENAI_IMAGE_MODEL: 'fake-image-model',
  OPENAI_IMAGE_QUALITY: 'medium',
  OPENAI_IMAGE_INPUT_USD_PER_MTOK: 0,
  OPENAI_IMAGE_OUTPUT_USD_PER_MTOK: 0,
  AI_CHAT_MAX_HISTORY: 20,
  AI_CHAT_MAX_OUTPUT_TOKENS: 4000,
  AI_CHAT_MAX_TOOL_ROUNDS: 3,
  PAYMENT_LINK_TTL_MINUTES: 15,
  PAYMENT_DUE_DAYS: 7,
  WEBRTC_ICE_SERVERS: '[{"urls":"stun:stun.l.google.com:19302"}]',
  SWAGGER_ENABLED: false,
};

/** `ConfigService` giả: `get(key)` đọc từ `DEFAULT_TEST_ENV` + `overrides`. */
export function fakeConfig<T = any>(overrides: Record<string, unknown> = {}): T {
  const values = { ...DEFAULT_TEST_ENV, ...overrides };
  return {
    get: (key: string) => values[key],
    getOrThrow: (key: string) => {
      if (!(key in values)) throw new Error(`Thiếu config ${key}`);
      return values[key];
    },
  } as T;
}

/** Bắt lỗi domain từ promise để kiểm tra lớp + mã: `expect(await caught(p)).toMatchObject({ code })`. */
export async function caught(promise: Promise<unknown>): Promise<any> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('Mong đợi promise bị reject nhưng nó resolve');
}

/** Như `caught` cho hàm đồng bộ. */
export function caughtSync(fn: () => unknown): any {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error('Mong đợi hàm ném lỗi nhưng không');
}
