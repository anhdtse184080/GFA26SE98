import 'reflect-metadata';
import { Logger } from '@nestjs/common';

// Unit test cố ý gây lỗi (mail lỗi, cổng thanh toán lỗi…); tắt log Nest để output gọn.
// Bật lại khi debug: `VITEST_NEST_LOG=1 npx vitest run ...`.
if (!process.env.VITEST_NEST_LOG) {
  Logger.overrideLogger(false);
}
