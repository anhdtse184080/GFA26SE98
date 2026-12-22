import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsDateOnly } from '../../../common/validation/date-only.js';
import { trim } from '../../../common/validation/transforms.js';
import {
  HANDOVER_ASSET_TYPES,
  type HandoverAssetType,
} from '../../designs/entities/design-asset.entity.js';

export class UpdateQuotationDto {
  /**
   * Hạn hiệu lực `YYYY-MM-DD` (giờ Việt Nam), không trước hôm nay; `null` = bỏ hạn (khi gửi sẽ đặt +14 ngày)
   * @example 2026-12-02
   */
  @IsOptional()
  @IsString()
  @IsDateOnly('validUntil')
  validUntil?: string | null;
}

export class ExtendQuotationDto {
  /**
   * Hạn hiệu lực mới `YYYY-MM-DD` (giờ Việt Nam), không trước hôm nay
   * @example 2026-12-31
   */
  @IsString()
  @IsDateOnly('validUntil')
  validUntil: string;
}

/** Một món khách muốn đổi: thành comment ghim vào món đó ở bản Lead sửa tiếp. */
export class QuotationChangeItemDto {
  /** Dòng báo giá (mỗi dòng ứng với một món trên bản vẽ) */
  @IsUUID()
  quotationItemId: string;

  /** Sản phẩm khách muốn đổi sang: đang bán, cùng danh mục với món; bỏ trống = chỉ báo muốn đổi */
  @IsOptional()
  @IsUUID()
  proposedProductId?: string;

  /** @example Muốn bàn ăn gỗ tối màu hơn */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class QuotationRevisionRequestDto {
  /** @example Sofa phòng khách vượt ngân sách, đổi mẫu rẻ hơn */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  reason: string;

  /** Các món muốn đổi (tối đa 100, mỗi dòng báo giá một lần); Lead thấy thành ghim trên 2D/3D */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => QuotationChangeItemDto)
  items?: QuotationChangeItemDto[];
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
