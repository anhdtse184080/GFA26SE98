import { describe, expect, it } from 'vitest';
import { ConflictError } from '../../../src/common/errors/index.js';
import { RegisterDto } from '../../../src/modules/auth/dto/auth.dto.js';
import { caught, makeUser, validateBody } from '../../helpers/index.js';
import { createAuthHarness } from './auth-harness.js';

const input = (overrides: Record<string, unknown> = {}) => ({
  email: 'new.customer@example.test',
  fullName: 'Khách Mới',
  phone: '0901234567',
  password: 'Password123',
  ...overrides,
});

describe('UT_Register', () => {
  it('UT_Register UTCID01 - email chưa đăng ký → user CUSTOMER INVITED, mật khẩu đã hash, OTP hash lưu và email gửi', async () => {
    const h = createAuthHarness();
    const user = await h.auth.register(input());

    expect(user.roleId).toBe(4);
    expect(user.status).toBe('INVITED');
    expect(user.createdById).toBeNull();
    expect(user.passwordHash).toBe('hashed:Password123');
    expect(user.passwordHash).not.toBe('Password123');
    expect(h.usersRepo.createIfEmailAvailable).toHaveBeenCalledWith(
      expect.objectContaining({ roleId: 4, status: 'INVITED' }),
    );
    // OTP: DB chỉ lưu hash (khác mã gốc trong email)
    const code = h.otpFor('new.customer@example.test');
    expect(code).toMatch(/^\d{6}$/);
    expect(h.otpRepo.rows).toHaveLength(1);
    expect(h.otpRepo.rows[0]).toMatchObject({
      userId: user.id,
      purpose: 'ACCOUNT_ACTIVATION',
    });
    expect(h.otpRepo.rows[0].codeHash).not.toContain(code!);
  });

  it('UT_Register UTCID02 - email đã đăng ký (ACTIVE) → ConflictError EMAIL_ALREADY_EXISTS, không lưu, không gửi mail', async () => {
    const existing = makeUser('CUSTOMER', { email: 'dup@example.test' });
    const h = createAuthHarness([existing]);
    const error = await caught(
      h.auth.register(input({ email: 'dup@example.test' })),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('EMAIL_ALREADY_EXISTS');
    expect(h.usersRepo.createIfEmailAvailable).not.toHaveBeenCalled();
    expect(h.mailer.sent).toHaveLength(0);
  });

  it('UT_Register UTCID03 - email đã đăng ký nhưng còn INVITED → ConflictError (code thật EMAIL_NOT_VERIFIED), không lưu, không gửi mail', async () => {
    const existing = makeUser('CUSTOMER', {
      email: 'pending@example.test',
      status: 'INVITED',
    });
    const h = createAuthHarness([existing]);
    const error = await caught(
      h.auth.register(input({ email: 'pending@example.test' })),
    );
    expect(error).toBeInstanceOf(ConflictError);
    // Excel ghi EMAIL_ALREADY_EXISTS; code thật trả EMAIL_NOT_VERIFIED (gợi ý gọi resend-otp).
    expect(error.code).toBe('EMAIL_NOT_VERIFIED');
    expect(h.usersRepo.createIfEmailAvailable).not.toHaveBeenCalled();
    expect(h.mailer.sent).toHaveLength(0);
  });

  it('UT_Register UTCID04 - mật khẩu đúng 8 ký tự (biên dưới) → hợp lệ, user CUSTOMER INVITED', async () => {
    const body = input({ password: 'Passwor1' });
    expect(body.password).toHaveLength(8);
    const dto = await validateBody(RegisterDto, body);
    expect(dto.ok).toBe(true);
    // Biên dưới - 1 bị chặn
    expect((await validateBody(RegisterDto, input({ password: 'Passw0r' }))).ok).toBe(false);

    const h = createAuthHarness();
    const user = await h.auth.register(input({ password: 'Passwor1' }));
    expect(user).toMatchObject({ roleId: 4, status: 'INVITED' });
  });

  it('UT_Register UTCID05 - mailer lỗi sau commit → user vẫn được lưu, lỗi chỉ log, không rollback', async () => {
    const h = createAuthHarness();
    h.mailer.failNext();
    const user = await h.auth.register(input());
    expect(h.store.get(user.id)).toBe(user);
    expect(user.status).toBe('INVITED');
    expect(h.mailer.sent).toHaveLength(0);
    // OTP đã được phát (commit trước khi gửi mail)
    expect(h.otpRepo.rows).toHaveLength(1);
  });
});
