import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  IsByteLength,
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import {
  normalizeEmail,
  PHONE_MESSAGE,
  PHONE_PATTERN,
  trim,
} from '../../../common/validation/transforms.js';

/** Ít nhất một chữ cái (kể cả có dấu) và một chữ số. */
const PASSWORD_PATTERN = /^(?=.*\p{L})(?=.*\d).+$/u;

/**
 * Quy tắc mật khẩu dùng chung cho đăng ký và đặt lại mật khẩu.
 * bcrypt chỉ dùng 72 byte đầu nên giới hạn theo byte UTF-8, không theo ký tự: chữ có dấu chiếm 2–3 byte, nên
 * 41 ký tự tiếng Việt đã quá 72 byte và hai mật khẩu chỉ khác phần đuôi sẽ bị coi là một (BUG-21).
 */
function IsNewPassword(field: string): PropertyDecorator {
  return applyDecorators(
    IsString(),
    MinLength(8, { message: `${field} phải có ít nhất 8 ký tự` }),
    MaxLength(72),
    IsByteLength(0, 72, {
      message: `${field} tối đa 72 byte (chữ có dấu tính 2–3 byte)`,
    }),
    Matches(PASSWORD_PATTERN, { message: `${field} phải có cả chữ và số` }),
  );
}

class EmailDto {
  /** @example customer@example.com */
  @Transform(normalizeEmail)
  @IsEmail({}, { message: 'email không hợp lệ' })
  @MaxLength(255)
  email: string;
}

export class RegisterDto extends EmailDto {
  /** @example Nguyễn Văn A */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  fullName: string;

  /** @example 0901234567 */
  @IsOptional()
  @Transform(trim)
  @Matches(PHONE_PATTERN, { message: PHONE_MESSAGE })
  phone?: string;

  /**
   * 8–72 ký tự, có cả chữ và số
   * @example Password123
   */
  @IsNewPassword('password')
  password: string;
}

class OtpDto extends EmailDto {
  /**
   * Mã 6 chữ số gửi qua email
   * @example 123456
   */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'otp phải gồm 6 chữ số' })
  otp: string;
}

export class VerifyEmailDto extends OtpDto {}

/** Staff/Designer/Supplier được Admin mời: OTP trong email lời mời + mật khẩu tự đặt. */
export class AcceptInviteDto extends OtpDto {
  /**
   * 8–72 ký tự, có cả chữ và số
   * @example Password123
   */
  @IsNewPassword('password')
  password: string;
}

export class ResendOtpDto extends EmailDto {}

export class ForgotPasswordDto extends EmailDto {}

export class ResetPasswordDto extends OtpDto {
  /**
   * 8–72 ký tự, có cả chữ và số
   * @example NewPassword123
   */
  @IsNewPassword('newPassword')
  newPassword: string;
}

export class LoginDto extends EmailDto {
  /** @example Password123 */
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  password: string;
}

export class ChangePasswordDto {
  /** @example Password123 */
  @IsString()
  @IsNotEmpty()
  @MaxLength(72)
  currentPassword: string;

  /**
   * 8–72 ký tự, có cả chữ và số, khác mật khẩu hiện tại
   * @example NewPassword123
   */
  @IsNewPassword('newPassword')
  newPassword: string;
}

export class RefreshTokenDto {
  /** Refresh token nhận được khi đăng nhập / refresh gần nhất */
  @IsString()
  @IsNotEmpty()
  @MaxLength(1024)
  refreshToken: string;
}
