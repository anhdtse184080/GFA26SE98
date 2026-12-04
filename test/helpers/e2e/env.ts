/**
 * Biến môi trường của app khi chạy e2e. Ghi đè lên `.env` của máy dev (process.env thắng file .env trong
 * `@nestjs/config`). DB test: `docker compose -f docker-compose.test.yml up -d` (cổng 5433).
 */
const fakeGcsCredentials = Buffer.from(
  JSON.stringify({
    client_email: 'e2e@example.test',
    private_key: '-----BEGIN PRIVATE KEY-----\nFAKE\n-----END PRIVATE KEY-----\n',
  }),
).toString('base64');

export const E2E_ENV: Record<string, string> = {
  NODE_ENV: 'test',
  PORT: '3999',
  POSTGRES_HOST: process.env.E2E_POSTGRES_HOST ?? '127.0.0.1',
  POSTGRES_PORT: process.env.E2E_POSTGRES_PORT ?? '5433',
  POSTGRES_USER: 'fa26se095_test',
  POSTGRES_PASSWORD: 'fa26se095_test',
  POSTGRES_DB: 'fa26se095_test',
  JWT_SECRET: 'e2e-only-jwt-secret-0123456789abcdef0123456789',
  JWT_EXPIRES_IN: '15m',
  REFRESH_TOKEN_EXPIRES_IN: '7d',
  SEED_ADMIN_EMAIL: 'admin@e2e.test',
  SEED_ADMIN_PASSWORD: 'Admin@12345',
  SEED_STAFF_EMAIL: 'staff@e2e.test',
  SEED_STAFF_PASSWORD: 'Demo@12345',
  SEED_DESIGNER_EMAIL: 'designer@e2e.test',
  SEED_DESIGNER_PASSWORD: 'Demo@12345',
  SEED_DESIGNER2_EMAIL: 'designer2@e2e.test',
  SEED_DESIGNER2_PASSWORD: 'Demo@12345',
  SEED_SUPPLIER_EMAIL: 'supplier@e2e.test',
  SEED_SUPPLIER_PASSWORD: 'Demo@12345',
  SEED_CUSTOMER_EMAIL: 'customer@e2e.test',
  SEED_CUSTOMER_PASSWORD: 'Demo@12345',
  FRONTEND_URL: 'http://localhost:5173',
  MAIL_DRIVER: 'log',
  GCS_BUCKET: 'e2e-fake-bucket',
  GCS_CREDENTIALS_BASE64: fakeGcsCredentials,
  // Không gọi OpenAI / PayOS thật: các port này bị thay bằng fake trong bootstrap.
  OPENAI_API_KEY: '',
  PAYOS_CLIENT_ID: '',
  PAYOS_API_KEY: '',
  PAYOS_CHECKSUM_KEY: '',
  AUTH_THROTTLE_LIMIT: '1000',
  SWAGGER_ENABLED: 'false',
  TZ: 'Asia/Ho_Chi_Minh',
};

/** Ghi `E2E_ENV` vào `process.env` (xóa các biến rỗng để validate coi như không khai báo). */
export function applyE2eEnv(): void {
  for (const [key, value] of Object.entries(E2E_ENV)) {
    if (value === '') delete process.env[key];
    else process.env[key] = value;
  }
}
