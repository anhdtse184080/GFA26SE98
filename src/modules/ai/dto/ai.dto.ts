import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  POSITIVE_MONEY_PATTERN,
  toMoneyString,
  trim,
} from '../../../common/validation/transforms.js';
import {
  KNOWLEDGE_SOURCE_TYPES,
  type KnowledgeSourceType,
} from '../entities/knowledge-chunk.entity.js';

export const MAX_AI_QUESTION_LENGTH = 2000;
export const DEFAULT_AI_MESSAGE_PAGE_LIMIT = 30;
export const MAX_AI_MESSAGE_PAGE_LIMIT = 100;

export class CreateAiConversationDto {
  /** Bỏ trống → lấy từ câu hỏi đầu tiên. @example Tư vấn phong cách phòng khách */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  title?: string;
}

/**
 * JSON `{ content }` (hỏi đáp), multipart `file` + `content?` + `styleId?` (Customer gửi ảnh phòng, v23), hoặc JSON
 * `{ content?, baseImageId, styleId? }` (Customer sửa tiếp một ảnh đã có trong hội thoại).
 */
export class SendAiMessageDto {
  /**
   * Câu hỏi cho trợ lý AI; bắt buộc khi không gửi ảnh. Khi gửi ảnh: yêu cầu thêm cho AI (tùy chọn).
   * @example Phong cách Japandi có hợp căn hộ 2 phòng ngủ 70 m² không?
   */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_AI_QUESTION_LENGTH)
  content?: string;

  /** Id ảnh đã có trong hội thoại (`attachments[].id`) để AI sửa tiếp; không gửi cùng `file` */
  @IsOptional()
  @IsUUID()
  baseImageId?: string;

  /** Phong cách để vẽ lại ảnh; bỏ trống = phong cách của ảnh đang sửa / phong cách ưa thích của dự án */
  @IsOptional()
  @IsUUID()
  styleId?: string;
}

export class AiMessagesQueryDto {
  /** id tin cũ nhất client đang có: chỉ lấy tin cũ hơn tin này */
  @IsOptional()
  @IsUUID()
  before?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(MAX_AI_MESSAGE_PAGE_LIMIT)
  limit: number = DEFAULT_AI_MESSAGE_PAGE_LIMIT;
}

export class KnowledgeChunksQueryDto {
  @IsOptional()
  @IsIn(KNOWLEDGE_SOURCE_TYPES)
  sourceType?: KnowledgeSourceType;
}

export const MAX_RECOMMENDATION_ELEMENTS = 50;
export const MAX_RECOMMENDATION_NOTE_LENGTH = 500;

/** Gợi ý combo (v22): đúng một trong `roomId` / `elementIds` (sai → 400 INVALID_RECOMMENDATION_SCOPE). */
export class CreateAiRecommendationDto {
  /** Gợi ý cho mọi món của một phòng trong bản này */
  @IsOptional()
  @IsUUID()
  roomId?: string;

  /** Hoặc chỉ các món này */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_RECOMMENDATION_ELEMENTS)
  @IsUUID('all', { each: true })
  elementIds?: string[];

  /** Gợi ý lại cả món đã chọn sản phẩm (mặc định chỉ món chưa chọn) */
  @IsOptional()
  @IsBoolean()
  includeChosen?: boolean;

  /** Mong muốn thêm của Designer. @example Tông gỗ sáng, vải màu kem */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(MAX_RECOMMENDATION_NOTE_LENGTH)
  note?: string;

  /** Ngân sách cho phần gợi ý (VND); bỏ trống = chia từ ngân sách dự án còn lại. @example 60000000 */
  @IsOptional()
  @Transform(toMoneyString)
  @IsString()
  @Matches(POSITIVE_MONEY_PATTERN, {
    message: 'budgetMax phải là số tiền VND > 0, tối đa 2 chữ số thập phân',
  })
  budgetMax?: string;
}

export class AcceptAiRecommendationDto {
  /** Chỉ số phương án trong `candidates` */
  @IsInt()
  @Min(0)
  candidateIndex: number;
}
