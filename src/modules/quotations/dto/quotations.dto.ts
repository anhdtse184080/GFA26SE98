import { Transform } from 'class-transformer';
import {
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { trim } from '../../../common/validation/transforms.js';
import {
  HANDOVER_ASSET_TYPES,
  type HandoverAssetType,
} from '../../designs/entities/design-asset.entity.js';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export class UpdateQuotationDto {
  /**
   * Hạn hiệu lực `YYYY-MM-DD` (giờ Việt Nam), không trước hôm nay; `null` = bỏ hạn (khi gửi sẽ đặt +14 ngày)
   * @example 2026-12-02
   */
  @IsOptional()
  @IsString()
  @Matches(DATE_PATTERN, { message: 'validUntil phải có dạng YYYY-MM-DD' })
  validUntil?: string | null;
}

export class ExtendQuotationDto {
  /**
   * Hạn hiệu lực mới `YYYY-MM-DD` (giờ Việt Nam), không trước hôm nay
   * @example 2026-12-31
   */
  @IsString()
  @Matches(DATE_PATTERN, { message: 'validUntil phải có dạng YYYY-MM-DD' })
  validUntil: string;
}

export class QuotationRevisionRequestDto {
  /** @example Sofa phòng khách vượt ngân sách, đổi mẫu rẻ hơn */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason: string;
}

export const QUOTATION_FILE_FORMATS = ['csv', 'pdf'] as const;
export type QuotationFileFormat = (typeof QUOTATION_FILE_FORMATS)[number];

export class QuotationFileQueryDto {
  @IsIn(QUOTATION_FILE_FORMATS)
  format: QuotationFileFormat;
}

export class UploadHandoverAssetsDto {
  /**
   * Loại file của cả lần upload: ảnh render (.png, .jpg ≤ 20 MB), model 3D (.glb ≤ 100 MB), tài liệu (.pdf, .csv, .xlsx ≤ 20 MB)
   * @example RENDER_IMAGE
   */
  @IsIn(HANDOVER_ASSET_TYPES)
  assetType: HandoverAssetType;
}

export class HandoverRevisionRequestDto {
  /** @example Thiếu ảnh render phòng ngủ master */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason: string;
}
