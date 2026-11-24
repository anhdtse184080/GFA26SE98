import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { trim } from '../../../common/validation/transforms.js';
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

export class SendAiMessageDto {
  /** Câu hỏi cho trợ lý AI. @example Phong cách Japandi có hợp căn hộ 2 phòng ngủ 70 m² không? */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(MAX_AI_QUESTION_LENGTH)
  content: string;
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
