import { plainToInstance, Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PaginationQueryDto } from '../../../common/pagination/pagination-query.dto.js';
import { trim } from '../../../common/validation/transforms.js';
import {
  REVISION_TYPES,
  type RevisionType,
} from '../entities/design-version.entity.js';

const CONTENT_MAX_LENGTH = 2000;
/** Số món sửa tối đa trong một lần lưu. */
const MAX_EDITS = 500;

/** Chuỗi số từ multipart → number; giá trị khác giữ nguyên để @IsNumber báo 400. */
const toNumber = ({ value }: { value: unknown }) =>
  typeof value === 'string' &&
  value.trim() !== '' &&
  !Number.isNaN(Number(value))
    ? Number(value)
    : value;

/**
 * Chuỗi JSON từ multipart → giá trị đã parse; JSON hỏng thì giữ nguyên chuỗi để @IsArray báo 400
 * (không ném lỗi trong transform, tránh 500).
 */
const parseJson = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  if (value.trim() === '') return undefined;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
};

/** Tầng của một file DXF: tầng có sẵn (`floorId`) hoặc tầng mới (`level` + `name`, `floorHeightMm` mặc định 3000). */
export class UploadFloorDto {
  @IsOptional()
  @IsUUID()
  floorId?: string;

  /** Tầng mới: 1 = tầng trệt, âm = tầng hầm @example 2 */
  @IsOptional()
  @IsInt()
  @Min(-5)
  @Max(200)
  level?: number;

  /** Tầng mới @example Tầng 2 */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  name?: string;

  /** Tầng mới: chiều cao tầng (sàn đến sàn), mm @example 3300 */
  @IsOptional()
  @IsInt()
  @Min(2000)
  @Max(10000)
  floorHeightMm?: number;
}

/**
 * Field text đi kèm file DXF (multipart/form-data). Nhiều tầng: các file ở field `files` + `floors` (JSON, cùng thứ tự).
 * Kiểu cũ (một tầng): một file ở field `file`, không gửi `floors` → tầng thấp nhất.
 */
export class UploadDesignVersionDto {
  /** @example Mặt bằng bố trí nội thất */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(CONTENT_MAX_LENGTH)
  description?: string;

  /** Bắt buộc từ bản thứ hai của giai đoạn; bản đầu tiên bỏ trống (chuỗi rỗng cũng coi như không gửi) */
  @Transform(({ value }: { value: unknown }) =>
    value === '' ? undefined : value,
  )
  @IsOptional()
  @IsIn(REVISION_TYPES)
  revisionType?: RevisionType;

  /**
   * Chiều cao tường (mét), mặc định 2.7
   * @example 2.7
   */
  @IsOptional()
  @Transform(toNumber)
  @IsNumber()
  @Min(2.2)
  @Max(4.5)
  wallHeight?: number;

  /**
   * JSON, cùng thứ tự với field `files`: mỗi phần tử `{ "floorId" }` (tầng có sẵn) hoặc
   * `{ "level", "name", "floorHeightMm"? }` (tầng mới). Tầng không upload giữ nguyên từ bản trước.
   * @example [{"floorId":"6f1c…"},{"level":2,"name":"Tầng 2","floorHeightMm":3300}]
   */
  @IsOptional()
  // @Transform thay cho @Type: tự đổi từng phần tử sang UploadFloorDto để whitelist và validate lồng nhau chạy được
  @Transform((params) => {
    const value = parseJson(params);
    return Array.isArray(value)
      ? value.map((item: unknown) =>
          item !== null && typeof item === 'object'
            ? plainToInstance(UploadFloorDto, item)
            : item,
        )
      : value;
  })
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  floors?: UploadFloorDto[];

  /**
   * JSON: id các comment gốc đã xử lý trong bản này → ADDRESSED ("đã xử lý ở" = version mới).
   * @example ["0b6e…"]
   */
  @IsOptional()
  @Transform(parseJson)
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  addressedCommentIds?: string[];

  /**
   * JSON: id các nháp phòng READY của bản hiện tại (Member upload DXF) gộp luôn vào version mới (nháp bị xóa, comment
   * Member đánh dấu trong nháp → ADDRESSED). Không gửi = upload như cũ. Id sai / nháp của bản khác → 400
   * INVALID_ROOM_DRAFTS.
   * @example ["5d2a…"]
   */
  @IsOptional()
  @Transform(parseJson)
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  roomDraftIds?: string[];
}

/** Điểm ghim trên mặt bằng (mét). */
export class PinPositionDto {
  @IsNumber({ allowNaN: false, allowInfinity: false })
  x: number;

  @IsNumber({ allowNaN: false, allowInfinity: false })
  y: number;
}

/**
 * Comment gốc: có `designElementId` = theo món; chỉ có `pinPosition` = chỗ trống; không có cả hai = comment chung.
 * Trả lời: chỉ `parentCommentId` + `content`. Tầng: theo món = tầng của món; ghim = `floorId` (bắt buộc khi version
 * nhiều tầng); comment chung, câu trả lời: không gửi `floorId`.
 */
export class CreateCommentDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CONTENT_MAX_LENGTH)
  content: string;

  @IsOptional()
  @IsUUID()
  floorId?: string;

  @IsOptional()
  @IsUUID()
  designElementId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => PinPositionDto)
  pinPosition?: PinPositionDto;

  @IsOptional()
  @IsUUID()
  parentCommentId?: string;

  /**
   * Khách đề xuất đổi mẫu (Core 5): chỉ CUSTOMER, comment gốc theo món (`designElementId`) trên bản RENDER_3D; sản phẩm
   * đang bán, cùng danh mục với món. Sai / vai khác gửi → 422 INVALID_PROPOSED_PRODUCT
   */
  @IsOptional()
  @IsUUID()
  proposedProductId?: string;
}

export const COMMENT_STATUS_ACTIONS = ['ADDRESS', 'ACCEPT', 'REOPEN'] as const;
export type CommentStatusAction = (typeof COMMENT_STATUS_ACTIONS)[number];

/**
 * - `ADDRESS` (Designer của dự án): OPEN → ADDRESSED ở bản hiện tại của giai đoạn
 * - `ACCEPT` (Customer): ADDRESSED → RESOLVED
 * - `REOPEN` (Customer, "Not yet"): ADDRESSED → OPEN, bắt buộc `reply`
 */
export class UpdateCommentStatusDto {
  @IsIn(COMMENT_STATUS_ACTIONS)
  action: CommentStatusAction;

  /** `ADDRESS`: phải là bản hiện tại của giai đoạn (có thể chính là bản của comment); bỏ trống = bản hiện tại */
  @IsOptional()
  @IsUUID()
  addressedInVersionId?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CONTENT_MAX_LENGTH)
  reply?: string;
}

export class CommentStatusQueryDto {
  /**
   * Trả thread nhìn từ version này (cùng dự án, cùng giai đoạn, không cũ hơn version của comment; sai → 400
   * INVALID_VIEW_VERSION); bỏ trống = version của comment
   */
  @IsOptional()
  @IsUUID()
  viewVersionId?: string;
}

/** Giai đoạn có bản vẽ (upload DXF / chỉnh sửa web). Concept lấy qua `GET /projects/:projectId/concepts`. */
export const STAGE_VERSION_TYPES = ['LAYOUT_2D', 'RENDER_3D'] as const;
export type StageVersionType = (typeof STAGE_VERSION_TYPES)[number];

export class ListDesignVersionsQueryDto {
  /** Mặc định LAYOUT_2D */
  @IsOptional()
  @IsIn(STAGE_VERSION_TYPES)
  versionType?: StageVersionType;
}

export class ProductOptionsQueryDto extends PaginationQueryDto {}

export class ElementModelQueryDto {
  /** Bỏ trống = sản phẩm đang chọn cho món; có = một lựa chọn cùng danh mục */
  @IsOptional()
  @IsUUID()
  productId?: string;
}

export class ComparisonQueryDto {
  /** Version so với `:id` (cùng dự án, cùng giai đoạn) */
  @IsUUID()
  with: string;

  /** Chỉ so món và tường / cửa của tầng này (tổng tiền vẫn cả nhà) */
  @IsOptional()
  @IsUUID()
  floorId?: string;
}

export const QUANTITY_FORMATS = ['json', 'csv'] as const;

export class QuantitiesQueryDto {
  /** `csv`: tải file CSV (UTF-8, mở bằng Excel); mặc định JSON */
  @IsOptional()
  @IsIn(QUANTITY_FORMATS)
  format?: (typeof QUANTITY_FORMATS)[number];
}

export class DesignFileQueryDto {
  /** Tầng của file; bắt buộc khi version có nhiều tầng */
  @IsOptional()
  @IsUUID()
  floorId?: string;
}

export class ElementSelectionDto {
  @IsUUID()
  elementId: string;

  /** Sản phẩm cùng danh mục với món, đang bán */
  @IsUUID()
  productId: string;
}

/** Đổi mẫu khi Lead lưu chỉnh sửa; có thể ghi lại gợi ý combo AI dẫn tới lựa chọn này. */
export class EditSelectionDto extends ElementSelectionDto {
  /**
   * Gợi ý AI (`POST /design-versions/:id/ai-recommendations`) của chính bản đang sửa có cặp món / sản phẩm này;
   * sai → 400 INVALID_RECOMMENDATION
   */
  @IsOptional()
  @IsUUID()
  recommendationId?: string;
}

export class ElementOverridesDto {
  @IsUUID()
  elementId: string;

  /**
   * Thuộc tính chỉnh trên web, thay toàn bộ `overrides` của món ({} = xóa hết)
   * @example { "mountHeight": 1.6, "on": true }
   */
  @IsObject()
  overrides: Record<string, unknown>;
}

/**
 * Lưu chỉnh sửa trên bản RENDER_3D hiện tại thành version mới. Bản nháp giữ ở frontend; chỉ gửi khi lưu.
 * Không thêm / xóa / dời món (sửa trong AutoCAD).
 */
export class SaveDesignEditDto {
  /** @example Đổi sofa sang mẫu vải sáng màu */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(CONTENT_MAX_LENGTH)
  description?: string;

  /**
   * Bắt buộc, trừ lần lưu đầu từ bản chọn sản phẩm do hệ thống tạo (`awaitingDesigner = true`): khi đó bỏ qua giá trị
   * gửi lên, luôn ghi MINOR (không tính Major)
   */
  @IsOptional()
  @IsIn(REVISION_TYPES)
  revisionType?: RevisionType;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_EDITS)
  @ValidateNested({ each: true })
  @Type(() => EditSelectionDto)
  selections?: EditSelectionDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_EDITS)
  @ValidateNested({ each: true })
  @Type(() => ElementOverridesDto)
  overrides?: ElementOverridesDto[];

  /** "Choose all remaining": món chưa chọn mà block trùng mã block của một sản phẩm đang bán → chọn sản phẩm đó */
  @IsOptional()
  @IsBoolean()
  chooseAllRemaining?: boolean;

  /**
   * Lý do bản này vượt hạn mức ngân sách (v24, gửi kèm cho khách). Bắt buộc khi tổng món đã chọn + phí thiết kế vượt
   * `budget_max × (1 + dung sai)` (thiếu → 422 `OVER_BUDGET_REASON_REQUIRED`); vượt > 30% → 422 `OVER_BUDGET_LIMIT`.
   * @example Khách yêu cầu đổi sofa sang da thật trong buổi trao đổi ngày 15/12
   */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(10)
  @MaxLength(1000)
  overBudgetReason?: string;

  /**
   * Id các comment gốc OPEN đang hiện ở bản đang sửa (kể cả chuyển từ bản trước) đã xử lý trong lần lưu này
   * → ADDRESSED ("đã xử lý ở" = version mới).
   * Id sai → 400 INVALID_ADDRESSED_COMMENTS.
   * @example ["0b6e2f4a-3c1d-4e8b-9a7f-2d5c8e1b4a60"]
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  addressedCommentIds?: string[];

  /**
   * Nháp phòng READY của bản này, gộp vào version mới; thay đổi trong `selections` / `overrides` đè lên nháp theo món.
   * Không tự áp dụng `addressedCommentIds` của nháp. Id sai → 400 INVALID_ROOM_DRAFTS.
   */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  roomDraftIds?: string[];
}

/** Thay toàn bộ nháp của một phòng. */
export class SaveRoomDraftDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_EDITS)
  @ValidateNested({ each: true })
  @Type(() => ElementSelectionDto)
  selections?: ElementSelectionDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(MAX_EDITS)
  @ValidateNested({ each: true })
  @Type(() => ElementOverridesDto)
  overrides?: ElementOverridesDto[];

  /** Comment gốc OPEN Member cho là đã xử lý: chỉ để Lead tick sẵn khi Merge & save */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  addressedCommentIds?: string[];
}

/** Field text kèm file DXF Member upload (multipart). */
export class RoomDraftUploadDto {
  /** Tầng của file; bắt buộc khi version có nhiều tầng */
  @IsOptional()
  @IsUUID()
  floorId?: string;
}

export class UpdateRoomDraftStatusDto {
  @IsIn(['READY'])
  status: 'READY';
}

export class CreateRevisionRequestDto {
  /** @example Phòng khách cần thêm chỗ để giày gần cửa */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CONTENT_MAX_LENGTH)
  content: string;
}

/** Khách mở lại một bản mặt bằng 2D (`POST /design-versions/:id/layout-reopening`). */
export class ReopenLayoutDto {
  /** Lý do quay lại bước mặt bằng (ghi vào yêu cầu sửa và comment gốc trên bản 2D mới). @example Muốn đổi vị trí giường sang tường kia */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(1000)
  reason: string;
}

export class CreateConceptDto {
  /** @example Japandi ấm, gỗ sồi sáng */
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title: string;

  /** Phong cách, bảng màu, vật liệu chính (dạng chữ) */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(CONTENT_MAX_LENGTH)
  description?: string;
}

export class UpdateConceptDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  title?: string;

  /** `null` = xóa mô tả */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(CONTENT_MAX_LENGTH)
  description?: string | null;
}
