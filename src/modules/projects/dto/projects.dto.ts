import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';
import { IsOptionalNotNull } from '../../../common/validation/optional.js';
import {
  normalizeEmail,
  POSITIVE_MONEY_PATTERN,
  toMoneyString,
  trim,
} from '../../../common/validation/transforms.js';
import {
  PROJECT_STATUSES,
  type ProjectStatus,
} from '../entities/project.entity.js';

const MONEY_MESSAGE =
  'phải > 0, tối đa 13 chữ số phần nguyên và 2 chữ số thập phân';

export class ListProjectsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsIn(PROJECT_STATUSES)
  status?: ProjectStatus;

  /** Tìm theo mã hoặc tiêu đề dự án */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class CreateProjectDto {
  /**
   * Email customer đã tự đăng ký và ACTIVE. Dự án chưa có căn hộ: căn tạo khi customer xác nhận kết quả khảo sát.
   * @example customer@fa26se095.local
   */
  @Transform(normalizeEmail)
  @IsEmail()
  @MaxLength(255)
  customerEmail: string;

  /** @example Thiết kế nội thất căn hộ 2PN Vinhomes */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  description?: string;

  /** Số người ở */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  householdSize?: number;

  /** Phong cách ưa thích (phải đang active) */
  @IsOptional()
  @IsUUID()
  preferredStyleId?: string;

  /**
   * Ngân sách tối thiểu (VND), > 0
   * @example 150000000
   */
  @Transform(toMoneyString)
  @IsString()
  @Matches(POSITIVE_MONEY_PATTERN, {
    message: `budgetMin ${MONEY_MESSAGE}`,
  })
  budgetMin: string;

  /**
   * Ngân sách tối đa (VND), ≥ budgetMin
   * @example 250000000
   */
  @Transform(toMoneyString)
  @IsString()
  @Matches(POSITIVE_MONEY_PATTERN, {
    message: `budgetMax ${MONEY_MESSAGE}`,
  })
  budgetMax: string;

  /** Dung sai vượt ngân sách (%), 0–10, mặc định 10 */
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10)
  budgetTolerancePercent?: number;
}

/** PATCH (chỉ khi DRAFT): bỏ field = giữ nguyên; `null` chỉ cho field không bắt buộc. Không đổi căn hộ/customer/staff. */
export class AssignDesignerDto {
  /** `user_id` của designer (ACTIVE, đang nhận dự án) */
  @IsUUID()
  designerId: string;
}

export class InvitableDesignersQueryDto {
  /** Tìm theo tên hoặc email, không phân biệt hoa thường */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  q?: string;
}

export class AddProjectMemberDto {
  /** `user_id` của designer (ACTIVE) */
  @IsUUID()
  designerId: string;
}

/** Thay cả đội: đúng 1 Lead + 0..n Member; người không có tên ở đây rời đội (phòng, nháp chuyển cho Lead). */
export class UpdateProjectTeamDto {
  /** `user_id` của Lead (ACTIVE; Lead mới phải đang nhận dự án) */
  @IsUUID()
  leadId: string;

  /** `user_id` các Member (ACTIVE), không chứa `leadId`; `[]` = không có Member */
  @IsArray()
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  memberIds: string[];
}

export class RoomAssignmentItemDto {
  @IsUUID()
  roomId: string;

  /** `user_id` của Lead hoặc Member; null = bỏ giao */
  @ValidateIf((o: RoomAssignmentItemDto) => o.designerId !== null)
  @IsUUID()
  designerId: string | null;
}

/** Chỉ các phòng được liệt kê thay đổi. */
export class UpdateRoomAssignmentsDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => RoomAssignmentItemDto)
  assignments: RoomAssignmentItemDto[];
}

export class UpdateProjectDto {
  @IsOptionalNotNull()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  description?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  householdSize?: number | null;

  @IsOptional()
  @IsUUID()
  preferredStyleId?: string | null;

  @IsOptionalNotNull()
  @Transform(toMoneyString)
  @IsString()
  @Matches(POSITIVE_MONEY_PATTERN, {
    message: `budgetMin ${MONEY_MESSAGE}`,
  })
  budgetMin?: string;

  @IsOptionalNotNull()
  @Transform(toMoneyString)
  @IsString()
  @Matches(POSITIVE_MONEY_PATTERN, {
    message: `budgetMax ${MONEY_MESSAGE}`,
  })
  budgetMax?: string;

  @IsOptionalNotNull()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(10)
  budgetTolerancePercent?: number;
}
