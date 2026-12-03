import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
} from '../../../src/common/errors/index.js';
import { AcceptInviteDto } from '../../../src/modules/auth/dto/auth.dto.js';
import {
  caught,
  invalidFields,
  makeAuthUser,
  validateBody,
} from '../../helpers/index.js';
import { createAuthHarness } from './auth-harness.js';

const EMAIL = 'designer.invited@example.test';

/** Admin tạo tài khoản DESIGNER → email mời kèm OTP. */
async function invited() {
  const h = createAuthHarness();
  const admin = makeAuthUser('ADMIN');
  h.usersRepo.createDesignerProfileIfCodeAvailable.mockResolvedValue({} as never);
  const user = await h.users.createAccount(
    {
      email: EMAIL,
      fullName: 'Designer Mời',
      phone: null,
      role: 'DESIGNER',
      designerProfile: { employeeCode: 'DS9001' } as never,
      supplierProfile: null,
    },
    admin,
  );
  return { h, user, code: h.otpFor(EMAIL)! };
}

describe('UT_AcceptInvitation', () => {
  it('UT_AcceptInvitation UTCID01 - INVITED do Admin tạo, OTP đúng, mật khẩu hợp lệ → lưu hash mật khẩu, user ACTIVE', async () => {
    const { h, user, code } = await invited();
    expect(user.passwordHash).toBeNull();
    const activated = await h.auth.acceptInvite(EMAIL, code, 'NewPass123');
    expect(activated.status).toBe('ACTIVE');
    expect(activated.passwordHash).toBe('hashed:NewPass123');
    expect(h.usersRepo.save).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: user.id,
        status: 'ACTIVE',
        passwordHash: 'hashed:NewPass123',
      }),
    );
  });

  it('UT_AcceptInvitation UTCID02 - OTP hết hạn → BusinessRuleError OTP_EXPIRED', async () => {
    const { h, code } = await invited();
    h.clock.advanceMinutes(72 * 60); // lời mời: 72 giờ
    const error = await caught(h.auth.acceptInvite(EMAIL, code, 'NewPass123'));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('OTP_EXPIRED');
  });

  it('UT_AcceptInvitation UTCID03 - user đã ACTIVE → lỗi "đã nhận lời mời" (code thật ConflictError INVITATION_ALREADY_ACCEPTED)', async () => {
    const { h, code } = await invited();
    await h.auth.acceptInvite(EMAIL, code, 'NewPass123');
    const error = await caught(h.auth.acceptInvite(EMAIL, code, 'NewPass123'));
    // Excel ghi BusinessRuleError; code thật ConflictError (409).
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('INVITATION_ALREADY_ACCEPTED');
  });

  it('UT_AcceptInvitation UTCID04 - mật khẩu ngắn hơn tối thiểu 1 ký tự (7) → bị validation chặn (400)', async () => {
    const result = await validateBody(AcceptInviteDto, {
      email: EMAIL,
      otp: '123456',
      password: 'Pass123',
    });
    expect(result.ok).toBe(false);
    expect(invalidFields(result)).toContain('password');
  });
});
