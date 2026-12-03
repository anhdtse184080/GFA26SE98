import { describe, expect, it } from 'vitest';
import { TooManyRequestsError } from '../../../src/common/errors/index.js';
import { caught } from '../../helpers/index.js';
import { createAuthHarness } from './auth-harness.js';

const EMAIL = 'resend@example.test';

async function registered() {
  const h = createAuthHarness();
  await h.auth.register({
    email: EMAIL,
    fullName: 'Khách',
    phone: null,
    password: 'Password123',
  });
  return h;
}

describe('UT_ResendOtp', () => {
  it('UT_ResendOtp UTCID01 - INVITED, đã qua cooldown → OTP cũ vô hiệu, OTP mới (hash) lưu, email gửi', async () => {
    const h = await registered();
    const first = h.otpFor(EMAIL);
    h.clock.advance(60_000); // cooldown 60 s
    await h.auth.resendActivationOtp(EMAIL);

    expect(h.mailer.sentTo(EMAIL)).toHaveLength(2);
    expect(h.otpRepo.rows).toHaveLength(2);
    const [old, fresh] = h.otpRepo.rows;
    expect(old.expiresAt).toEqual(h.clock.now()); // bị cắt hạn ngay lúc phát mã mới
    expect(fresh.expiresAt.getTime()).toBeGreaterThan(h.clock.now().getTime());
    const second = h.otpFor(EMAIL);
    expect(fresh.codeHash).not.toContain(second!);
    // Mã cũ không dùng được nữa (OTP mới nhất là mã mới).
    if (first !== second) {
      const error = await caught(h.auth.verifyEmail(EMAIL, first!));
      expect(error.code).toBe('OTP_INVALID');
    }
  });

  it('UT_ResendOtp UTCID02 - gửi lại trong cooldown (còn 1 s) → TooManyRequestsError OTP_RESEND_TOO_SOON, không gửi mail', async () => {
    const h = await registered();
    h.clock.advance(59_000);
    const error = await caught(h.auth.resendActivationOtp(EMAIL));
    expect(error).toBeInstanceOf(TooManyRequestsError);
    expect(error.code).toBe('OTP_RESEND_TOO_SOON');
    expect(error.details.retryAfterSeconds).toBe(1);
    expect(h.mailer.sentTo(EMAIL)).toHaveLength(1);
  });

  it('UT_ResendOtp UTCID03 - email không tồn tại → trả thành công, không gửi gì (chống dò email)', async () => {
    const h = await registered();
    await expect(
      h.auth.resendActivationOtp('nobody@example.test'),
    ).resolves.toBeUndefined();
    expect(h.mailer.sentTo('nobody@example.test')).toHaveLength(0);
    expect(h.otpRepo.rows).toHaveLength(1);
  });
});
