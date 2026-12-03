import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  UnauthorizedError,
} from '../../../src/common/errors/index.js';
import { caught, makeUser } from '../../helpers/index.js';
import { createAuthHarness } from './auth-harness.js';

const EMAIL = 'reset@example.test';

function withActiveUser() {
  const user = makeUser('CUSTOMER', {
    email: EMAIL,
    passwordHash: 'hashed:OldPass123',
    sessionId: 'sid-1',
    refreshTokenHash: 'h-1',
  });
  return { h: createAuthHarness([user]), user };
}

describe('UT_ResetPassword', () => {
  it('UT_ResetPassword UTCID01 - email ACTIVE yêu cầu đặt lại → lưu OTP PASSWORD_RESET và gửi email', async () => {
    const { h, user } = withActiveUser();
    await h.auth.requestPasswordReset(EMAIL);
    expect(h.otpRepo.rows).toHaveLength(1);
    expect(h.otpRepo.rows[0]).toMatchObject({
      userId: user.id,
      purpose: 'PASSWORD_RESET',
    });
    expect(h.mailer.sentTo(EMAIL)).toHaveLength(1);
    expect(h.otpFor(EMAIL)).toMatch(/^\d{6}$/);
  });

  it('UT_ResetPassword UTCID02 - email chưa đăng ký → trả thành công, không gửi email', async () => {
    const { h } = withActiveUser();
    await expect(
      h.auth.requestPasswordReset('nobody@example.test'),
    ).resolves.toBeUndefined();
    expect(h.mailer.sent).toHaveLength(0);
    expect(h.otpRepo.rows).toHaveLength(0);
  });

  it('UT_ResetPassword UTCID03 - OTP đúng, mật khẩu mới hợp lệ → cập nhật hash, thu hồi phiên hiện tại', async () => {
    const { h, user } = withActiveUser();
    await h.auth.requestPasswordReset(EMAIL);
    await h.auth.resetPassword(EMAIL, h.otpFor(EMAIL)!, 'NewPass456');
    expect(user.passwordHash).toBe('hashed:NewPass456');
    expect(user.sessionId).toBeNull();
    expect(user.refreshTokenHash).toBeNull();
    expect(h.usersRepo.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        passwordHash: 'hashed:NewPass456',
        sessionId: null,
      }),
    );
  });

  it('UT_ResetPassword UTCID04 - OTP sai → BusinessRuleError (code thật OTP_INVALID)', async () => {
    const { h, user } = withActiveUser();
    await h.auth.requestPasswordReset(EMAIL);
    const code = h.otpFor(EMAIL)!;
    const wrong = code === '000000' ? '111111' : '000000';
    const error = await caught(h.auth.resetPassword(EMAIL, wrong, 'NewPass456'));
    expect(error).toBeInstanceOf(BusinessRuleError);
    // Excel ghi INVALID_OTP; code thật OTP_INVALID.
    expect(error.code).toBe('OTP_INVALID');
    expect(user.passwordHash).toBe('hashed:OldPass123');
  });

  it('UT_ResetPassword UTCID05 - đổi mật khẩu với mật khẩu hiện tại đúng → cập nhật hash, phiên cũ bị thay', async () => {
    const { h, user } = withActiveUser();
    const tokens = await h.auth.changePassword(user.id, 'OldPass123', 'NewPass456');
    expect(user.passwordHash).toBe('hashed:NewPass456');
    // Phiên cũ bị thu hồi, phiên mới được mở (đổi mật khẩu xong cấp token mới).
    expect(user.sessionId).not.toBe('sid-1');
    expect(user.refreshTokenHash).not.toBe('h-1');
    expect(tokens.accessToken).toEqual(expect.any(String));
  });

  it('UT_ResetPassword UTCID06 - đổi mật khẩu với mật khẩu hiện tại sai → UnauthorizedError (code thật INVALID_CURRENT_PASSWORD)', async () => {
    const { h, user } = withActiveUser();
    const error = await caught(
      h.auth.changePassword(user.id, 'Wrong123', 'NewPass456'),
    );
    expect(error).toBeInstanceOf(UnauthorizedError);
    // Excel ghi "UnauthorizedError / BusinessRuleError WRONG_PASSWORD"; code thật INVALID_CURRENT_PASSWORD.
    expect(error.code).toBe('INVALID_CURRENT_PASSWORD');
    expect(user.passwordHash).toBe('hashed:OldPass123');
  });
});
