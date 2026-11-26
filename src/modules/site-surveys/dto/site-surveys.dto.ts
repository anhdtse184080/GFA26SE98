import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsISO8601,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsOptionalNotNull } from '../../../common/validation/optional.js';
import { trim } from '../../../common/validation/transforms.js';
import {
  PROPERTY_TYPES,
  type PropertyType,
} from '../../apartments/entities/apartment.entity.js';
import {
  ROOM_TYPES,
  type RoomType,
} from '../../apartments/entities/room.entity.js';

/** Diện tích tối đa theo NUMERIC(8,2). */
const MAX_AREA = 999999;
const MAX_SLOTS = 3;
const MAX_FLOORS = 20;
const MAX_ROOMS_PER_FLOOR = 50;

export class ProposedSlotDto {
  /** ISO 8601 có múi giờ @example 2026-11-20T09:00:00+07:00 */
  @IsISO8601({ strict: true })
  startAt: string;

  /** Sau `startAt` @example 2026-11-20T11:00:00+07:00 */
  @IsISO8601({ strict: true })
  endAt: string;
}

/** Thông tin căn (customer nhập sơ bộ khi đặt lịch; Lead ghi lại khi khảo sát). */
export class SurveyLocationDto {
  /** `APARTMENT` (mặc định) = căn hộ chung cư, `HOUSE` = nhà nhiều tầng */
  @IsOptional()
  @IsIn(PROPERTY_TYPES)
  propertyType?: PropertyType;

  /** Tên chung cư / dự án @example Vinhomes Grand Park */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  buildingName: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  address: string;

  /** Tòa / block @example S1.02 */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  tower?: string;

  /** Mã căn @example S1.02-1205 */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  unitNo: string;

  /** Tầng của căn trong tòa nhà */
  @IsOptional()
  @IsInt()
  @Min(-10)
  @Max(200)
  floorNo?: number;
}

/** Customer đặt lịch khảo sát. */
export class CreateSiteSurveyDto extends SurveyLocationDto {
  /** 1–3 khung giờ mong muốn, ở tương lai */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SLOTS)
  @ValidateNested({ each: true })
  @Type(() => ProposedSlotDto)
  proposedSlots: ProposedSlotDto[];

  /** Ghi chú cho designer (giờ giấc, cách vào tòa nhà…) */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  note?: string;
}

/** Customer đổi lịch / sửa địa chỉ trước buổi khảo sát. Bỏ field = giữ nguyên; gửi `proposedSlots` → chờ Lead chốt lại. */
export class UpdateSiteSurveyDto {
  @IsOptionalNotNull()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SLOTS)
  @ValidateNested({ each: true })
  @Type(() => ProposedSlotDto)
  proposedSlots?: ProposedSlotDto[];

  @IsOptionalNotNull()
  @IsIn(PROPERTY_TYPES)
  propertyType?: PropertyType;

  @IsOptionalNotNull()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  buildingName?: string;

  @IsOptionalNotNull()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  address?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  tower?: string | null;

  @IsOptionalNotNull()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  unitNo?: string;

  @IsOptional()
  @IsInt()
  @Min(-10)
  @Max(200)
  floorNo?: number | null;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  note?: string | null;
}

/**
 * Lead chốt giờ: gửi `slotIndex` (chọn một khung khách đề xuất) **hoặc** `startAt` + `endAt` (dời sang giờ khác).
 * Lịch chốt trả ở `scheduledSlot`; `proposedSlots` (khung khách đăng ký) giữ nguyên.
 */
export class ScheduleSiteSurveyDto {
  /** Chỉ số khung trong `proposedSlots` đang trả về (0-based) @example 0 */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(MAX_SLOTS - 1)
  slotIndex?: number;

  /** Dời giờ: bắt đầu, ở tương lai @example 2026-11-20T09:00:00+07:00 */
  @IsOptional()
  @IsISO8601({ strict: true })
  startAt?: string;

  /** Dời giờ: kết thúc, sau `startAt` @example 2026-11-20T11:00:00+07:00 */
  @IsOptional()
  @IsISO8601({ strict: true })
  endAt?: string;
}

/** Lý do hủy lịch / từ chối kết quả khảo sát. */
export class SiteSurveyReasonDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

export class SurveyRoomDto {
  /** Tên phòng (duy nhất trong tầng) @example Phòng ngủ master */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  @IsIn(ROOM_TYPES)
  roomType: RoomType;

  /** m², > 0 */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Max(MAX_AREA)
  area?: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  purpose?: string;
}

export class SurveyFloorDto {
  /** 1 = tầng trệt; âm = tầng hầm (duy nhất trong lượt khảo sát) */
  @IsInt()
  @Min(-5)
  @Max(200)
  level: number;

  /** @example Tầng 1 */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name: string;

  /** Chiều cao tầng (sàn đến sàn), mm; mặc định 3000 */
  @IsOptional()
  @IsInt()
  @Min(1000)
  @Max(20000)
  floorHeightMm?: number;

  /** Diện tích đo thực tế (m²), > 0 @example 65.5 */
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsPositive()
  @Max(MAX_AREA)
  measuredArea: number;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  note?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_ROOMS_PER_FLOOR)
  @ValidateNested({ each: true })
  @Type(() => SurveyRoomDto)
  rooms?: SurveyRoomDto[];
}

/**
 * Lead ghi kết quả đo (thay toàn bộ): thông tin căn + từng tầng. Tầng giữ nguyên `level` thì giữ ảnh đã upload;
 * tầng bỏ khỏi danh sách bị xóa kèm ảnh.
 */
export class SiteSurveyMeasurementDto extends SurveyLocationDto {
  /** Mã layout theo chủ đầu tư @example 2PN-A1 */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  layoutCode?: string;

  /** @deprecated Khảo sát không còn ghi số phòng ngủ; nhận để client cũ không bị 400, bị bỏ qua. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  bedroomCount?: number;

  /** @deprecated Khảo sát không còn ghi số WC; nhận để client cũ không bị 400, bị bỏ qua. */
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(20)
  bathroomCount?: number;

  /** Ghi chú của Lead về hiện trạng */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  note?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_FLOORS)
  @ValidateNested({ each: true })
  @Type(() => SurveyFloorDto)
  floors: SurveyFloorDto[];
}
