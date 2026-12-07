import { describe, expect, it } from 'vitest';
import {
  PHONE_MESSAGE,
  PHONE_PATTERN,
} from '../../../src/common/validation/transforms.js';
import { RegisterDto } from '../../../src/modules/auth/dto/auth.dto.js';
import { CreateContactInquiryDto } from '../../../src/modules/contact-inquiries/dto/contact-inquiries.dto.js';
import {
  CreateAccountDto,
  UpdateMeDto,
} from '../../../src/modules/users/dto/users.dto.js';
import { validateBody } from '../../helpers/index.js';

/** Mọi DTO có số điện thoại dùng chung `PHONE_PATTERN`: chỉ nhận số di động Việt Nam. */
const bodies: [string, new () => object, (phone: string) => object][] = [
  [
    'RegisterDto (đăng ký)',
    RegisterDto,
    (phone) => ({
      email: 'new.customer@example.test',
      fullName: 'Khách Mới',
      password: 'Password123',
      phone,
    }),
  ],
  ['UpdateMeDto (hồ sơ)', UpdateMeDto, (phone) => ({ phone })],
  [
    'CreateAccountDto (Admin tạo tài khoản)',
    CreateAccountDto,
    (phone) => ({
      email: 'staff01@example.test',
      fullName: 'Staff',
      role: 'STAFF',
      phone,
    }),
  ],
  [
    'CreateContactInquiryDto (form liên hệ)',
    CreateContactInquiryDto,
    (phone) => ({
      fullName: 'Nguyễn Văn A',
      email: 'khach@example.com',
      topic: 'NEW_PROJECT',
      message: 'Tôi muốn thiết kế căn hộ',
      phone,
    }),
  ],
];

describe('UT_PhoneNumber', () => {
  it.each(['0912345678', '+84912345678', '0381234567', '0900000001'])(
    'UT_PhoneNumber UTCID01 - %s → hợp lệ (di động Việt Nam; gồm số seed 0900000001)',
    (phone) => {
      expect(PHONE_PATTERN.test(phone)).toBe(true);
    },
  );

  it.each([
    '+12025550123',
    '0212345678',
    '091234567',
    '09123456789',
    '84912345678',
    '+840912345678',
  ])('UT_PhoneNumber UTCID02 - %s → không hợp lệ', (phone) => {
    expect(PHONE_PATTERN.test(phone)).toBe(false);
  });

  it.each(bodies)(
    'UT_PhoneNumber UTCID03 - %s: 0912345678 và +84912345678 → qua validation',
    async (_name, dto, body) => {
      for (const phone of ['0912345678', '+84912345678']) {
        const result = await validateBody(dto, body(phone));
        expect(result.ok).toBe(true);
      }
    },
  );

  it.each(bodies)(
    'UT_PhoneNumber UTCID04 - %s: +12025550123 / 0212345678 → 400 phone với thông báo số di động Việt Nam',
    async (_name, dto, body) => {
      for (const phone of ['+12025550123', '0212345678']) {
        const result = await validateBody(dto, body(phone));
        expect(result.ok).toBe(false);
        if (result.ok) continue;
        expect(result.fields).toEqual([
          { field: 'phone', errors: [PHONE_MESSAGE] },
        ]);
      }
    },
  );
});
