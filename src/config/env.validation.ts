import 'reflect-metadata';
import { plainToInstance, Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
  Max,
  Min,
  MinLength,
  ValidateBy,
  ValidateIf,
  validateSync,
} from 'class-validator';
import { decodeGcsCredentials } from '../infrastructure/gcs-file-storage.js';

export const NODE_ENVS = ['development', 'test', 'production'] as const;

export const MAIL_DRIVERS = ['smtp', 'log'] as const;

export type MailDriver = (typeof MAIL_DRIVERS)[number];

export class EnvironmentVariables {
  @IsIn(NODE_ENVS)
  NODE_ENV: (typeof NODE_ENVS)[number];

  @IsInt()
  @Min(1)
  @Max(65535)
  PORT: number;

  @IsString()
  @IsNotEmpty()
  POSTGRES_HOST: string;

  @IsInt()
  @Min(1)
  @Max(65535)
  POSTGRES_PORT: number;

  @IsString()
  @IsNotEmpty()
  POSTGRES_USER: string;

  @IsString()
  @IsNotEmpty()
  POSTGRES_PASSWORD: string;

  @IsString()
  @IsNotEmpty()
  POSTGRES_DB: string;

  @IsString()
  @MinLength(32)
  JWT_SECRET: string;

  @IsString()
  @IsNotEmpty()
  JWT_EXPIRES_IN: string;

  /** Hạn refresh token, dạng `7d` (thư viện `ms`). */
  @IsString()
  @IsNotEmpty()
  REFRESH_TOKEN_EXPIRES_IN: string;

  /** Tài khoản Admin đầu tiên do `npm run seed` tạo. */
  @IsEmail()
  SEED_ADMIN_EMAIL: string;

  @IsString()
  @MinLength(8)
  SEED_ADMIN_PASSWORD: string;

  /**
   * Cho phép `npm run seed` tạo 4 tài khoản demo (Staff/Designer/Supplier/Customer) cả khi
   * NODE_ENV=production (bản public dùng để demo). Mặc định tắt. Chuyển tay như `MAIL_SECURE`.
   */
  @Transform(({ obj }: { obj: Record<string, unknown> }) =>
    obj.SEED_DEMO_ACCOUNTS === undefined
      ? false
      : parseBoolean(obj.SEED_DEMO_ACCOUNTS),
  )
  @IsBoolean()
  SEED_DEMO_ACCOUNTS: boolean = false;

  /** Tài khoản demo mỗi role do `npm run seed` tạo (ACTIVE, đăng nhập được ngay; production chỉ tạo khi `SEED_DEMO_ACCOUNTS=true`). */
  @IsEmail()
  SEED_STAFF_EMAIL: string = 'trang.nguyen@arcnsync.vn';

  @IsString()
  @MinLength(8)
  SEED_STAFF_PASSWORD: string = 'Demo@12345';

  @IsEmail()
  SEED_DESIGNER_EMAIL: string = 'khoa.tran@arcnsync.vn';

  @IsString()
  @MinLength(8)
  SEED_DESIGNER_PASSWORD: string = 'Demo@12345';

  @IsEmail()
  SEED_DESIGNER2_EMAIL: string = 'anh.le@arcnsync.vn';

  @IsString()
  @MinLength(8)
  SEED_DESIGNER2_PASSWORD: string = 'Demo@12345';

  @IsEmail()
  SEED_SUPPLIER_EMAIL: string = 'kinhdoanh@mocviet.vn';

  @IsString()
  @MinLength(8)
  SEED_SUPPLIER_PASSWORD: string = 'Demo@12345';

  @IsEmail()
  SEED_CUSTOMER_EMAIL: string = 'ngochan.vo@gmail.com';

  @IsString()
  @MinLength(8)
  SEED_CUSTOMER_PASSWORD: string = 'Demo@12345';

  /** Gốc URL của frontend, dùng tạo link trong email mời kích hoạt. */
  @IsUrl({ require_tld: false, require_protocol: true })
  FRONTEND_URL: string;

  /** `log` (mặc định): chỉ in email ra log. `smtp`: gửi thật, bắt buộc đủ biến MAIL_*. */
  @IsIn(MAIL_DRIVERS)
  MAIL_DRIVER: MailDriver = 'log';

  @ValidateIf(isSmtp)
  @IsString()
  @IsNotEmpty()
  MAIL_HOST?: string;

  @ValidateIf(isSmtp)
  @IsInt()
  @Min(1)
  @Max(65535)
  MAIL_PORT?: number;

  /** Chuyển tay vì implicit conversion biến chuỗi `'false'` thành `true`. */
  @ValidateIf(isSmtp)
  @Transform(({ obj }: { obj: Record<string, unknown> }) =>
    parseBoolean(obj.MAIL_SECURE),
  )
  @IsBoolean()
  MAIL_SECURE?: boolean;

  @ValidateIf(isSmtp)
  @IsString()
  @IsNotEmpty()
  MAIL_USER?: string;

  @ValidateIf(isSmtp)
  @IsString()
  @IsNotEmpty()
  MAIL_PASSWORD?: string;

  @ValidateIf(isSmtp)
  @IsString()
  @IsNotEmpty()
  MAIL_FROM?: string;

  /** Thời gian sống của OTP (phút). */
  @IsInt()
  @Min(1)
  OTP_TTL_MINUTES: number = 15;

  /** Thời hạn OTP trong email mời kích hoạt tài khoản do Admin tạo (giờ). */
  @IsInt()
  @Min(1)
  INVITE_OTP_TTL_HOURS: number = 72;

  /** Số lần nhập sai tối đa cho một OTP. */
  @IsInt()
  @Min(1)
  OTP_MAX_ATTEMPTS: number = 5;

  /** Khoảng chờ tối thiểu giữa hai lần gửi OTP (giây). */
  @IsInt()
  @Min(1)
  OTP_RESEND_COOLDOWN_SECONDS: number = 60;

  /** Rate limit cho login/register/resend-otp/verify-email: tối đa `LIMIT` request mỗi `TTL` giây, theo IP + route. */
  @IsInt()
  @Min(1)
  AUTH_THROTTLE_LIMIT: number = 10;

  @IsInt()
  @Min(1)
  AUTH_THROTTLE_TTL_SECONDS: number = 60;

  /** Số lượt gọi AI mặc định của mỗi dự án mới (`projects.ai_generation_limit`). */
  @IsInt()
  @Min(0)
  AI_GENERATION_LIMIT_DEFAULT: number = 50;

  /**
   * Khóa OpenAI cho chat AI (Responses API) và embedding RAG. Không khai báo thì app vẫn chạy, gửi tin cho trợ lý AI
   * trả 503 AI_PROVIDER_NOT_CONFIGURED, `npm run ai:index` dừng.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  OPENAI_API_KEY?: string;

  /** Model chat (nên dùng bản "mini" mới nhất cho độ trễ / chi phí thấp). */
  @IsString()
  @IsNotEmpty()
  OPENAI_CHAT_MODEL: string = 'gpt-5.4-mini';

  /**
   * Mức suy luận gửi kèm (`reasoning.effort`) cho model GPT-5.x; để trống với model không suy luận (vd `gpt-4.1-mini`).
   * Mức thấp → chữ đầu tiên về nhanh hơn.
   */
  @IsOptional()
  @IsIn(['none', 'minimal', 'low', 'medium', 'high'])
  OPENAI_CHAT_REASONING_EFFORT?: string;

  /** Model embedding (hỗ trợ tham số `dimensions`; rút còn 768 chiều, khớp cột `knowledge_chunks.embedding`). */
  @IsString()
  @IsNotEmpty()
  OPENAI_EMBEDDING_MODEL: string = 'text-embedding-3-small';

  /** Đơn giá model chat (USD / 1 triệu token) để ghi `ai_generations.cost`; 0 = không tính. */
  @IsNumber()
  @Min(0)
  OPENAI_CHAT_INPUT_USD_PER_MTOK: number = 0;

  @IsNumber()
  @Min(0)
  OPENAI_CHAT_OUTPUT_USD_PER_MTOK: number = 0;

  /** Model sửa ảnh (v23: khách gửi ảnh phòng trong chat AI, AI vẽ lại theo phong cách). `gpt-image-1` đã ngừng. */
  @IsString()
  @IsNotEmpty()
  OPENAI_IMAGE_MODEL: string = 'gpt-image-2';

  /** Chất lượng ảnh sinh ra (càng cao càng chậm / đắt). */
  @IsIn(['low', 'medium', 'high'])
  OPENAI_IMAGE_QUALITY: 'low' | 'medium' | 'high' = 'medium';

  /** Mức bám ảnh gốc; chỉ khai báo với model hỗ trợ (vd `gpt-image-1.5`), `gpt-image-2` để trống. */
  @IsOptional()
  @IsIn(['low', 'high'])
  OPENAI_IMAGE_INPUT_FIDELITY?: 'low' | 'high';

  /** Đơn giá model ảnh (USD / 1 triệu token: đầu vào gồm chữ + ảnh, đầu ra là ảnh) để ghi `ai_generations.cost`. */
  @IsNumber()
  @Min(0)
  OPENAI_IMAGE_INPUT_USD_PER_MTOK: number = 0;

  @IsNumber()
  @Min(0)
  OPENAI_IMAGE_OUTPUT_USD_PER_MTOK: number = 0;

  /** Số tin gần nhất của hội thoại gửi kèm cho model. */
  @IsInt()
  @Min(2)
  @Max(100)
  AI_CHAT_MAX_HISTORY: number = 20;

  /** Giới hạn token mỗi lượt trả lời (gồm cả phần suy luận của model GPT-5.x). */
  @IsInt()
  @Min(256)
  @Max(32000)
  AI_CHAT_MAX_OUTPUT_TOKENS: number = 4000;

  /** Số vòng gọi tool tối đa trong một câu trả lời. */
  @IsInt()
  @Min(1)
  @Max(10)
  AI_CHAT_MAX_TOOL_ROUNDS: number = 3;

  /** Bucket Google Cloud Storage (private) lưu file: ảnh/model 3D sản phẩm… */
  @IsString()
  @IsNotEmpty()
  GCS_BUCKET: string;

  /** JSON key của service account (quyền đọc/ghi object trên bucket), mã hóa base64 trên một dòng. */
  @IsGcsCredentials()
  GCS_CREDENTIALS_BASE64: string;

  /**
   * Khóa kênh thanh toán PayOS (my.payos.vn → Kênh thanh toán). Không khai báo thì app vẫn chạy,
   * tạo link thanh toán trả 503 PAYMENT_GATEWAY_NOT_CONFIGURED.
   */
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  PAYOS_CLIENT_ID?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  PAYOS_API_KEY?: string;

  @IsOptional()
  @IsString()
  @IsNotEmpty()
  PAYOS_CHECKSUM_KEY?: string;

  /** Thời hạn link / mã QR thanh toán (phút). */
  @IsInt()
  @Min(1)
  @Max(1440)
  PAYMENT_LINK_TTL_MINUTES: number = 15;

  /** Hạn thanh toán của một đợt (`payment_milestones.due_date`) = ngày phát hành (giờ Việt Nam) + số ngày này. */
  @IsInt()
  @Min(1)
  @Max(365)
  PAYMENT_DUE_DAYS: number = 7;

  /**
   * ICE server cho gọi video WebRTC (chat, v18): JSON mảng `RTCIceServer` (`[{ "urls": "stun:..." }, { "urls":
   * "turn:...", "username": "...", "credential": "..." }]`). Mặc định chỉ STUN công khai của Google; mạng 4G / NAT
   * chặt cần thêm TURN.
   */
  @IsIceServersJson()
  WEBRTC_ICE_SERVERS: string = DEFAULT_WEBRTC_ICE_SERVERS;

  /** Bật Swagger UI tại `/docs` (mặc định bật). Chuyển tay như `MAIL_SECURE`. */
  @Transform(({ obj }: { obj: Record<string, unknown> }) =>
    obj.SWAGGER_ENABLED === undefined
      ? true
      : parseBoolean(obj.SWAGGER_ENABLED),
  )
  @IsBoolean()
  SWAGGER_ENABLED: boolean = true;
}

/** Một ICE server trả cho trình duyệt (`RTCIceServer`). */
export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

const DEFAULT_WEBRTC_ICE_SERVERS = '[{"urls":"stun:stun.l.google.com:19302"}]';

/** `WEBRTC_ICE_SERVERS` → danh sách ICE server; sai cấu trúc → `null`. */
export function parseIceServers(value: string): IceServerConfig[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null;
  const servers: IceServerConfig[] = [];
  for (const item of parsed as unknown[]) {
    if (typeof item !== 'object' || item === null) return null;
    const { urls, username, credential } = item as Record<string, unknown>;
    const validUrls =
      (typeof urls === 'string' && urls.length > 0) ||
      (Array.isArray(urls) &&
        urls.length > 0 &&
        urls.every((u) => typeof u === 'string' && u.length > 0));
    if (!validUrls) return null;
    if (username !== undefined && typeof username !== 'string') return null;
    if (credential !== undefined && typeof credential !== 'string') return null;
    servers.push({
      urls: urls as string | string[],
      ...(username !== undefined ? { username } : {}),
      ...(credential !== undefined ? { credential } : {}),
    });
  }
  return servers;
}

/** Không in giá trị (có thể chứa mật khẩu TURN). */
function IsIceServersJson() {
  return ValidateBy({
    name: 'isIceServersJson',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' && parseIceServers(value) !== null,
      defaultMessage: () =>
        'WEBRTC_ICE_SERVERS phải là JSON mảng ICE server, mỗi phần tử có "urls" (chuỗi hoặc mảng chuỗi)',
    },
  });
}

/** Không in giá trị trong thông báo lỗi (là secret). */
function IsGcsCredentials() {
  return ValidateBy({
    name: 'isGcsCredentials',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' && decodeGcsCredentials(value) !== null,
      defaultMessage: () =>
        'GCS_CREDENTIALS_BASE64 phải là JSON key service account (có client_email, private_key) mã hóa base64',
    },
  });
}

function isSmtp(env: EnvironmentVariables): boolean {
  return env.MAIL_DRIVER === 'smtp';
}

function parseBoolean(value: unknown): unknown {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/** Validate biến môi trường khi khởi động; thiếu hoặc sai thì ném lỗi để app dừng. */
export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const env = plainToInstance(EnvironmentVariables, config, {
    enableImplicitConversion: true,
  });
  const errors = validateSync(env, { skipMissingProperties: false });

  if (errors.length > 0) {
    const lines = errors.map(
      (e) =>
        ` - ${e.property}: ${Object.values(e.constraints ?? {}).join('; ')}`,
    );
    throw new Error(
      `Invalid environment variables (kiểm tra file .env):\n${lines.join('\n')}`,
    );
  }
  return env;
}
