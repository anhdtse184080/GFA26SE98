import { Transform, Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';
import { trim } from '../../../common/validation/transforms.js';

export const DEFAULT_MESSAGE_PAGE_LIMIT = 30;
export const MAX_MESSAGE_PAGE_LIMIT = 100;
export const MAX_MESSAGE_CONTENT_LENGTH = 4000;

export class ChatContactsQueryDto extends PaginationQueryDto {
  /** Tìm theo họ tên, email hoặc tên công ty (supplier) */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class OpenConversationDto {
  /** Người muốn nhắn tin */
  @IsUUID()
  participantId: string;
}

export class MessagesQueryDto {
  /** id tin cũ nhất client đang có: chỉ lấy tin cũ hơn tin này */
  @IsOptional()
  @IsUUID()
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_MESSAGE_PAGE_LIMIT)
  limit: number = DEFAULT_MESSAGE_PAGE_LIMIT;
}

/** JSON (tin TEXT) hoặc các field của multipart kèm `file` (tin FILE). */
export class SendMessageDto {
  /** Bắt buộc khi không có file. @example Anh xem giúp em bản mặt bằng mới nhé */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_MESSAGE_CONTENT_LENGTH)
  content?: string;

  /** Ngữ cảnh: dự án chung của hai người */
  @IsOptional()
  @IsUUID()
  projectId?: string;

  /** Ngữ cảnh: version thuộc `projectId` (không gửi `projectId` thì lấy theo version) */
  @IsOptional()
  @IsUUID()
  designVersionId?: string;
}
