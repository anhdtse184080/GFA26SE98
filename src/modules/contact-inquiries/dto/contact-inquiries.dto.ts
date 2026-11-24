import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  normalizeEmail,
  PHONE_PATTERN,
  toBoolean,
  trim,
} from '../../../common/validation/transforms.js';
import {
  CONTACT_INQUIRY_PROPERTY_TYPES,
  CONTACT_INQUIRY_STATUSES,
  CONTACT_INQUIRY_TOPICS,
  type ContactInquiryPropertyType,
  type ContactInquiryStatus,
  type ContactInquiryTopic,
} from '../entities/contact-inquiry.entity.js';

export const MAX_INQUIRY_LIST_LIMIT = 100;
export const DEFAULT_INQUIRY_LIST_LIMIT = 50;

/** Form liên hệ công khai. */
export class CreateContactInquiryDto {
  /** @example Nguyễn Văn A */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  fullName: string;

  /** @example khach@example.com */
  @Transform(normalizeEmail)
  @IsEmail()
  @MaxLength(255)
  email: string;

  /** @example 0901234567 */
  @IsOptional()
  @Transform(trim)
  @Matches(PHONE_PATTERN, {
    message: 'phone gồm 9–15 chữ số, có thể bắt đầu bằng +',
  })
  phone?: string;

  @IsIn(CONTACT_INQUIRY_TOPICS)
  topic: ContactInquiryTopic;

  @IsOptional()
  @IsIn(CONTACT_INQUIRY_PROPERTY_TYPES)
  propertyType?: ContactInquiryPropertyType;

  /** @example Tôi muốn thiết kế căn hộ 2 phòng ngủ ở Vinhomes Grand Park */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  message: string;

  /** Honeypot (ô ẩn trên form): người thật để trống; có giá trị → trả thành công giả, không lưu. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  website?: string;
}

export class ContactInquiriesQueryDto {
  @IsOptional()
  @IsIn(CONTACT_INQUIRY_STATUSES)
  status?: ContactInquiryStatus;

  @IsOptional()
  @IsIn(CONTACT_INQUIRY_TOPICS)
  topic?: ContactInquiryTopic;

  /** Tìm theo họ tên / email / nội dung. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  /** `true` → chỉ yêu cầu do người gọi xử lý. */
  @IsOptional()
  @Transform(toBoolean)
  @IsBoolean()
  mine?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_INQUIRY_LIST_LIMIT)
  limit?: number;
}

export class UpdateContactInquiryDto {
  @IsOptional()
  @IsIn(CONTACT_INQUIRY_STATUSES)
  status?: ContactInquiryStatus;

  /** `null` → xóa ghi chú. */
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  staffNote?: string | null;

  /** `true` → người gọi nhận xử lý (yêu cầu NEW tự sang IN_PROGRESS nếu không gửi `status`). */
  @IsOptional()
  @IsBoolean()
  assignToMe?: boolean;
}
