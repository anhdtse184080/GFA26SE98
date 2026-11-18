import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  StreamableFile,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { AuthUser } from '../../common/auth/auth-user.js';
import { CurrentUser, Roles } from '../../common/auth/decorators.js';
import {
  MultiFileUpload,
  type UploadedFileFields,
} from '../../common/upload/multi-file-upload.js';
import {
  CreateSiteSurveyDto,
  ScheduleSiteSurveyDto,
  SiteSurveyMeasurementDto,
  SiteSurveyReasonDto,
  UpdateSiteSurveyDto,
} from './dto/site-surveys.dto.js';
import {
  SiteSurveyListResponseDto,
  SiteSurveyResponseDto,
  SurveyPhotoListResponseDto,
} from './dto/site-surveys.response.dto.js';
import {
  invalidSurveyPhoto,
  MAX_SURVEY_PHOTO_BYTES,
  MAX_SURVEY_PHOTOS_PER_UPLOAD,
  SiteSurveyMeasurementsService,
} from './site-survey-measurements.service.js';
import { SiteSurveysService } from './site-surveys.service.js';

const PHOTOS_BODY = {
  schema: {
    type: 'object',
    required: ['files'],
    properties: {
      files: { type: 'array', items: { type: 'string', format: 'binary' } },
    },
  },
};

/**
 * Khảo sát hiện trạng (DB_CONTEXT v12): `/projects/:projectId/site-surveys`, `/site-surveys/:id/...`,
 * `/site-survey-floors/:id/photos`. Chỉ khi dự án DRAFT chưa có căn hộ. Xem được: người xem được dự án.
 */
@ApiTags('site-surveys')
@Controller()
export class SiteSurveysController {
  constructor(
    private readonly surveys: SiteSurveysService,
    private readonly measurements: SiteSurveyMeasurementsService,
  ) {}

  /**
   * Customer của dự án đặt lịch: 1–3 khung giờ (tương lai) + địa chỉ, thông tin căn sơ bộ → REQUESTED; email Lead + Staff.
   * Dự án ≠ DRAFT → 422 PROJECT_NOT_EDITABLE; đã có căn → 422 PROJECT_ALREADY_SURVEYED; chưa có Lead → 422
   * DESIGNER_NOT_ASSIGNED; đã có lịch đang hiệu lực → 409 SITE_SURVEY_EXISTS; khung giờ sai → 400.
   */
  @Roles('CUSTOMER')
  @Post('projects/:projectId/site-surveys')
  async book(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @Body() dto: CreateSiteSurveyDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(
      await this.surveys.book(projectId, actor, {
        proposedSlots: dto.proposedSlots,
        propertyType: dto.propertyType ?? 'APARTMENT',
        buildingName: dto.buildingName,
        address: dto.address,
        tower: dto.tower ?? null,
        unitNo: dto.unitNo,
        floorNo: dto.floorNo ?? null,
        note: dto.note ?? null,
      }),
    );
  }

  /** Các lượt khảo sát của dự án (kể cả đã hủy), mới nhất trước. */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('projects/:projectId/site-surveys')
  async listByProject(
    @Param('projectId', new ParseUUIDPipe()) projectId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyListResponseDto> {
    return SiteSurveyListResponseDto.from(
      await this.surveys.listByProject(projectId, actor),
    );
  }

  /** Chi tiết lượt khảo sát: lịch hẹn, thông tin căn, từng tầng (diện tích, phòng, ảnh). */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('site-surveys/:id')
  async detail(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(await this.surveys.get(id, actor));
  }

  /**
   * Customer đổi khung giờ (→ REQUESTED, chờ Lead chốt lại) và/hoặc sửa địa chỉ sơ bộ; chỉ khi REQUESTED | SCHEDULED
   * (khác → 422 INVALID_SITE_SURVEY_STATUS_TRANSITION).
   */
  @Roles('CUSTOMER')
  @Patch('site-surveys/:id')
  async updateBooking(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateSiteSurveyDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(
      await this.surveys.updateBooking(id, actor, {
        proposedSlots: dto.proposedSlots,
        propertyType: dto.propertyType,
        buildingName: dto.buildingName,
        address: dto.address,
        tower: dto.tower,
        unitNo: dto.unitNo,
        floorNo: dto.floorNo,
        note: dto.note,
      }),
    );
  }

  /**
   * Lead chốt giờ: `{ slotIndex }` (khung khách đề xuất) hoặc `{ startAt, endAt }` (dời giờ, tương lai) → SCHEDULED;
   * response có `scheduledSlot` (lịch chốt), `proposedSlots` (khung khách đăng ký) giữ nguyên; email customer. Không phải Lead → 403 NOT_PROJECT_DESIGNER.
   */
  @Roles('DESIGNER')
  @Put('site-surveys/:id/schedule')
  async schedule(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ScheduleSiteSurveyDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(
      await this.surveys.schedule(id, actor, {
        slotIndex: dto.slotIndex,
        startAt: dto.startAt,
        endAt: dto.endAt,
      }),
    );
  }

  /** Hủy lịch (REQUESTED | SCHEDULED): customer của dự án, Lead, Staff phụ trách, Admin; email các bên còn lại. */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Post('site-surveys/:id/cancellation')
  @HttpCode(HttpStatus.OK)
  async cancel(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SiteSurveyReasonDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(
      await this.surveys.cancel(id, actor, dto.reason),
    );
  }

  /**
   * Lead ghi kết quả đo (thay toàn bộ): thông tin căn, số phòng ngủ / WC, từng tầng (diện tích, chiều cao, phòng).
   * Tầng giữ `level` thì giữ ảnh; tầng bỏ khỏi danh sách bị xóa kèm ảnh. Chỉ khi SCHEDULED | REJECTED.
   * Tầng trùng `level` / phòng trùng tên trong tầng → 400.
   */
  @Roles('DESIGNER')
  @Put('site-surveys/:id/measurement')
  async recordMeasurement(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SiteSurveyMeasurementDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(
      await this.measurements.recordMeasurement(id, actor, {
        propertyType: dto.propertyType ?? 'APARTMENT',
        buildingName: dto.buildingName,
        address: dto.address,
        tower: dto.tower ?? null,
        unitNo: dto.unitNo,
        floorNo: dto.floorNo ?? null,
        layoutCode: dto.layoutCode ?? null,
        bedroomCount: dto.bedroomCount,
        bathroomCount: dto.bathroomCount,
        note: dto.note ?? null,
        floors: dto.floors.map((f) => ({
          level: f.level,
          name: f.name,
          floorHeightMm: f.floorHeightMm ?? null,
          measuredArea: f.measuredArea.toFixed(2),
          note: f.note ?? null,
          rooms: (f.rooms ?? []).map((r) => ({
            name: r.name,
            roomType: r.roomType,
            area: r.area === undefined ? null : r.area.toFixed(2),
            purpose: r.purpose ?? null,
          })),
        })),
      }),
    );
  }

  /**
   * Lead nộp kết quả → SUBMITTED (chờ customer xác nhận), email customer. Thiếu số đo / ảnh của tầng nào → 422
   * SURVEY_INCOMPLETE (`details.missingPhotoLevels`).
   */
  @Roles('DESIGNER')
  @Post('site-surveys/:id/submission')
  @HttpCode(HttpStatus.OK)
  async submit(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(
      await this.measurements.submit(id, actor),
    );
  }

  /**
   * Customer xác nhận kết quả → CONFIRMED: hệ thống tạo căn hộ (hoặc cập nhật căn trùng tên chung cư, tòa, mã căn) kèm
   * tầng + phòng, gắn vào dự án; email Lead + Staff. Căn trùng đang có dự án khác chưa kết thúc → 409 APARTMENT_HAS_ACTIVE_PROJECT.
   */
  @Roles('CUSTOMER')
  @Post('site-surveys/:id/confirmation')
  @HttpCode(HttpStatus.OK)
  async confirm(
    @Param('id', new ParseUUIDPipe()) id: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(await this.surveys.confirm(id, actor));
  }

  /** Customer từ chối kết quả kèm lý do → REJECTED (Lead sửa và nộp lại); email Lead + Staff. */
  @Roles('CUSTOMER')
  @Post('site-surveys/:id/rejection')
  @HttpCode(HttpStatus.OK)
  async reject(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SiteSurveyReasonDto,
    @CurrentUser() actor: AuthUser,
  ): Promise<SiteSurveyResponseDto> {
    return SiteSurveyResponseDto.from(
      await this.surveys.reject(id, actor, dto.reason),
    );
  }

  /**
   * Lead thêm ảnh hiện trạng cho một tầng (multipart field `files`, tối đa 10 ảnh/lần, mỗi ảnh PNG/JPEG/WebP ≤ 10 MB;
   * tối đa 30 ảnh/tầng). Sai định dạng / quá lớn → 422 INVALID_SURVEY_PHOTO; quá số ảnh → 422 SURVEY_PHOTO_LIMIT_REACHED.
   */
  @Roles('DESIGNER')
  @Post('site-survey-floors/:id/photos')
  @UseInterceptors(
    MultiFileUpload(
      { files: MAX_SURVEY_PHOTOS_PER_UPLOAD },
      MAX_SURVEY_PHOTO_BYTES,
      () => invalidSurveyPhoto(),
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(PHOTOS_BODY)
  async addPhotos(
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFiles() uploaded: UploadedFileFields | undefined,
    @CurrentUser() actor: AuthUser,
  ): Promise<SurveyPhotoListResponseDto> {
    return SurveyPhotoListResponseDto.from(
      await this.measurements.addPhotos(id, actor, uploaded?.files ?? []),
    );
  }

  /** Tải ảnh hiện trạng (người xem được dự án). */
  @Roles('ADMIN', 'STAFF', 'CUSTOMER', 'DESIGNER')
  @Get('site-survey-floors/:id/photos/:photoId')
  @ApiProduces('image/png', 'image/jpeg', 'image/webp')
  async downloadPhoto(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('photoId', new ParseUUIDPipe()) photoId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<StreamableFile> {
    const file = await this.measurements.getPhoto(id, photoId, actor);
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `inline; filename="${encodeURIComponent(file.fileName)}"`,
    });
  }

  /** Lead xóa một ảnh (SCHEDULED | REJECTED). */
  @Roles('DESIGNER')
  @Delete('site-survey-floors/:id/photos/:photoId')
  @HttpCode(HttpStatus.NO_CONTENT)
  async deletePhoto(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('photoId', new ParseUUIDPipe()) photoId: string,
    @CurrentUser() actor: AuthUser,
  ): Promise<void> {
    await this.measurements.deletePhoto(id, photoId, actor);
  }
}
