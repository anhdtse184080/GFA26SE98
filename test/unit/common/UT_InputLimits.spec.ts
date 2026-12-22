import { describe, expect, it } from 'vitest';
import { RegisterDto, ResetPasswordDto } from '../../../src/modules/auth/dto/auth.dto.js';
import {
  ExtendQuotationDto,
  UpdateQuotationDto,
} from '../../../src/modules/quotations/dto/quotations.dto.js';
import { CreateAccountDto } from '../../../src/modules/users/dto/users.dto.js';
import { invalidFields, validateBody } from '../../helpers/index.js';

const register = (password: string) => ({
  email: 'new.customer@example.test',
  fullName: 'Khách Mới',
  password,
});

/** BUG-21 (mật khẩu theo byte) và BUG-20 (ngày không có thật). */
describe('UT_InputLimits', () => {
  it('UT_InputLimits UTCID01 - mật khẩu đúng 72 byte (34 chữ "ă" + Ab12) → hợp lệ', async () => {
    const password = `${'ă'.repeat(34)}Ab12`;
    expect(Buffer.byteLength(password)).toBe(72);
    expect(invalidFields(await validateBody(RegisterDto, register(password)))).toEqual([]);
  });

  it('UT_InputLimits UTCID02 - mật khẩu 42 ký tự nhưng 80 byte → 400 field password (đăng ký và đặt lại)', async () => {
    const password = `${'ă'.repeat(38)}AAA1`;
    expect(password.length).toBeLessThan(72);
    expect(invalidFields(await validateBody(RegisterDto, register(password)))).toEqual(['password']);
    const reset = await validateBody(ResetPasswordDto, {
      email: 'a@example.test',
      otp: '123456',
      newPassword: password,
    });
    expect(invalidFields(reset)).toEqual(['newPassword']);
  });

  it.each(['2027-02-30', '2027-04-31', '2027-13-01', '2027-2-3', '2027-02-29'])(
    'UT_InputLimits UTCID03 - validUntil %s không phải ngày có thật / sai dạng → 400 field validUntil',
    async (validUntil) => {
      expect(invalidFields(await validateBody(UpdateQuotationDto, { validUntil }))).toEqual(['validUntil']);
      expect(invalidFields(await validateBody(ExtendQuotationDto, { validUntil }))).toEqual(['validUntil']);
    },
  );

  it.each(['2027-02-28', '2028-02-29', '2027-12-31'])(
    'UT_InputLimits UTCID04 - validUntil %s là ngày có thật → hợp lệ',
    async (validUntil) => {
      expect(invalidFields(await validateBody(ExtendQuotationDto, { validUntil }))).toEqual([]);
    },
  );

  it('UT_InputLimits UTCID05 - Admin tạo Supplier với partnerSince 2026-02-30 → 400 field partnerSince', async () => {
    const result = await validateBody(CreateAccountDto, {
      email: 'supplier01@example.test',
      fullName: 'Supplier',
      role: 'SUPPLIER',
      supplierProfile: {
        companyName: 'Nội thất A',
        taxCode: '0123456789',
        businessAddress: '1 Lê Lợi',
        partnerSince: '2026-02-30',
      },
    });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('partnerSince');
  });
});
