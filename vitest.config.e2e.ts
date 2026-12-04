import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

/**
 * E2E: test/e2e/<module>/*.e2e-spec.ts trên app Nest thật + PostgreSQL (ParadeDB) trong Docker
 * (`docker compose -f docker-compose.test.yml up -d`). Dịch vụ ngoài được thay bằng fake (test/helpers/e2e).
 */
export default defineConfig({
  plugins: [tsconfigPaths()],
  resolve: {
    // sharp (addon native) không được gọi trong e2e (preview ảnh là fake); nạp lại ở mỗi file test làm worker trên
    // Windows thoát đột ngột → thay bằng stub.
    alias: { sharp: fileURLToPath(new URL('./test/helpers/e2e/sharp-stub.ts', import.meta.url)) },
  },
  test: {
    globals: true,
    root: './',
    include: ['test/e2e/**/*.e2e-spec.ts'],
    globalSetup: ['./test/helpers/e2e/global-setup.ts'],
    // Các file e2e dùng chung một DB và truncate giữa các file → chạy tuần tự.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // E2E không bao giờ gửi mail thật, kể cả khi .env của máy dev đặt MAIL_DRIVER=smtp.
    env: { MAIL_DRIVER: 'log', TZ: 'Asia/Ho_Chi_Minh' },
  },
});
