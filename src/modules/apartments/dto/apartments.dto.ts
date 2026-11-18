import { Transform } from 'class-transformer';
import { IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';
import { trim } from '../../../common/validation/transforms.js';

export class ListApartmentsQueryDto extends PaginationQueryDto {
  /** Tìm theo tên chung cư, địa chỉ hoặc mã căn */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;

  /** Chỉ Staff/Admin: lọc theo chủ căn (Customer luôn chỉ thấy căn của mình) */
  @IsOptional()
  @IsUUID()
  ownerId?: string;
}
