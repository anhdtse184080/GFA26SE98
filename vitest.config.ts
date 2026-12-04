import { defineConfig } from 'vitest/config';
import tsconfigPaths from 'vite-tsconfig-paths';

/**
 * Unit test: test/unit/<module>/*.spec.ts.
 * Không có DB, không gọi mạng: repository mock + fake ở test/helpers.
 */
export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`.
  plugins: [tsconfigPaths()],
  test: {
    globals: true,
    root: './',
    include: ['test/**/*.spec.ts'],
    exclude: ['**/node_modules/**', 'dist/**', 'test/e2e/**'],
    passWithNoTests: true,
    setupFiles: ['./test/helpers/setup-unit.ts'],
    // Unit test không bao giờ gửi mail thật / gọi provider thật.
    env: { MAIL_DRIVER: 'log', TZ: 'Asia/Ho_Chi_Minh' },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'json-summary', 'html'],
      reportsDirectory: './coverage',
      include: ['src/modules/**/*.service.ts', 'src/common/**/*.ts'],
      exclude: [
        '**/dto/**',
        '**/*.dto.ts',
        '**/entities/**',
        '**/*.entity.ts',
        '**/migrations/**',
        '**/*.module.ts',
        'src/main.ts',
      ],
    },
  },
});
