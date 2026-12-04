import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
  TooManyRequestsError,
} from '../../../src/common/errors/index.js';
import { caught } from '../../helpers/index.js';
import { createAuthHarness } from './auth-harness.js';

const EMAIL = 'verify@example.test';

/** Customer tự đăng ký (INVITED) và đã nhận OTP qua email. */
async function registered() {
  const h = createAuthHarness();
  const user = await h.auth.register({
    email: EMAIL,
    fullName: 'Khách',
    phone: null,
    password: 'Password123',
  });
  const code = h.otpFor(EMAIL)!;
  const wrong = code === '000000' ? '111111' : '000000';
  return { h, user, code, wrong };
}

describe('UT_VerifyEmail', () => {
  it('UT_VerifyEmail UTCID01 - INVITED, OTP đúng và còn hạn → user ACTIVE, OTP đánh dấu đã dùng', async () => {
    const { h, user, code } = await registered();
    const activated = await h.auth.verifyEmail(EMAIL, code);
    expect(activated.status).toBe('ACTIVE');
    expect(activated.activatedAt).toEqual(h.clock.now());
    expect(h.usersRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: user.id, status: 'ACTIVE' }),
    );
    expect(h.otpRepo.rows[0].verifiedAt).toEqual(h.clock.now());
  });

  it('UT_VerifyEmail UTCID02 - OTP sai → BusinessRuleError OTP_INVALID, tăng số lần sai', async () => {
    const { h, wrong } = await registered();
    const error = await caught(h.auth.verifyEmail(EMAIL, wrong));
    expect(error).toBeInstanceOf(BusinessRuleError);
    // Excel ghi INVALID_OTP; code thật OTP_INVALID.
    expect(error.code).toBe('OTP_INVALID');
    expect(h.otpRepo.rows[0].attemptCount).toBe(1);
    expect(error.details.remainingAttempts).toBe(4);
  });

  it('UT_VerifyEmail UTCID03 - OTP hết hạn → BusinessRuleError OTP_EXPIRED', async () => {
    const { h, code } = await registered();
    h.clock.advanceMinutes(15); // TTL = 15 phút, đúng mốc hết hạn
    const error = await caught(h.auth.verifyEmail(EMAIL, code));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('OTP_EXPIRED');
  });

  it('UT_VerifyEmail UTCID04 - đã sai max-1 lần, sai tiếp → OTP_INVALID; đạt max thì OTP bị khóa', async () => {
    const { h, code, wrong } = await registered();
    h.otpRepo.rows[0].attemptCount = 4; // OTP_MAX_ATTEMPTS = 5
    const error = await caught(h.auth.verifyEmail(EMAIL, wrong));
    expect(error.code).toBe('OTP_INVALID');
    expect(error.details.remainingAttempts).toBe(0);
    expect(h.otpRepo.rows[0].attemptCount).toBe(5);

    // Đủ 5 lần sai: kể cả mã đúng cũng bị chặn.
    const locked = await caught(h.auth.verifyEmail(EMAIL, code));
    expect(locked).toBeInstanceOf(TooManyRequestsError);
    expect(locked.code).toBe('OTP_TOO_MANY_ATTEMPTS');
  });

  it('UT_VerifyEmail UTCID05 - user đã ACTIVE → lỗi "đã xác thực" (code thật ConflictError EMAIL_ALREADY_VERIFIED)', async () => {
    const { h, user, code } = await registered();
    await h.auth.verifyEmail(EMAIL, code);
    expect(h.store.get(user.id)!.status).toBe('ACTIVE');
    const error = await caught(h.auth.verifyEmail(EMAIL, code));
    // Excel ghi BusinessRuleError; code thật ném ConflictError (409).
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('EMAIL_ALREADY_VERIFIED');
  });

  it('UT_VerifyEmail UTCID06 - email không tồn tại → lỗi (code thật BusinessRuleError OTP_INVALID, không lộ email)', async () => {
    const { h } = await registered();
    const error = await caught(
      h.auth.verifyEmail('nobody@example.test', '123456'),
    );
    // Excel ghi NotFoundError; code thật cố ý trả OTP_INVALID để không lộ email có tồn tại hay không.
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('OTP_INVALID');
  });
});
