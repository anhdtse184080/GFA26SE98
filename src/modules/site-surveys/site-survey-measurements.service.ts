import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Decimal } from 'decimal.js';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  NotFoundError,
  RequestValidationError,
} from '../../common/errors/index.js';
import { siteSurveySubmittedEmail } from '../../common/mail-templates/site-survey.template.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import { detectImageType } from '../../common/upload/image-type.js';
import type { UploadedFileData } from '../../common/upload/single-file-upload.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { DEFAULT_FLOOR_HEIGHT_MM } from '../apartments/entities/floor.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import {
  MAX_PHOTOS_PER_FLOOR,
  type SiteSurveyFloor,
  type SurveyPhoto,
  type SurveyRoom,
} from './entities/site-survey-floor.entity.js';
import type {
  SiteSurvey,
  SurveyLocation,
} from './entities/site-survey.entity.js';
import {
  type NewSiteSurveyFloor,
  SiteSurveysRepository,
} from './site-surveys.repository.js';
import { SiteSurveysService } from './site-surveys.service.js';

/** Mỗi ảnh tối đa 10 MB, mỗi lần upload tối đa 10 ảnh. */
export const MAX_SURVEY_PHOTO_BYTES = 10 * 1024 * 1024;
export const MAX_SURVEY_PHOTOS_PER_UPLOAD = 10;
/** Giới hạn NUMERIC(8,2) của `net_area`. */
const MAX_TOTAL_AREA = new Decimal('999999.99');

/** Dùng cả ở interceptor upload (multer chặn file vượt giới hạn). */
export function invalidSurveyPhoto(
  message = 'Ảnh hiện trạng phải là PNG, JPEG hoặc WebP, tối đa 10 MB',
): BusinessRuleError {
  return new BusinessRuleError('INVALID_SURVEY_PHOTO', message, {
    allowedTypes: ['image/png', 'image/jpeg', 'image/webp'],
    maxBytes: MAX_SURVEY_PHOTO_BYTES,
  });
}

export interface SurveyFloorInput {
  level: number;
  name: string;
  /** `null` = mặc định 3000 mm. */
  floorHeightMm: number | null;
  /** m², string. */
  measuredArea: string;
  note: string | null;
  rooms: SurveyRoom[];
}

export interface MeasurementInput extends SurveyLocation {
  layoutCode: string | null;
  bedroomCount: number;
  bathroomCount: number;
  note: string | null;
  floors: SurveyFloorInput[];
}

/** File ảnh tải về. */
export interface SurveyPhotoFile {
  data: Buffer;
  contentType: string;
  fileName: string;
}

/**
 * Lead ghi kết quả khảo sát hiện trạng (tách khỏi `SiteSurveysService` vì vượt ~600 dòng): số đo chung + từng tầng
 * (diện tích, chiều cao, phòng), ảnh hiện trạng theo tầng (FileStorage), nộp cho customer xác nhận.
 * Ghi được khi SCHEDULED (đã đến nhà) hoặc REJECTED (khách yêu cầu sửa); dự án phải còn DRAFT chưa có căn.
 */
@Injectable()
export class SiteSurveyMeasurementsService {
  private readonly logger = new Logger(SiteSurveyMeasurementsService.name);

  constructor(
    private readonly surveys: SiteSurveysRepository,
    private readonly surveyService: SiteSurveysService,
    private readonly projects: ProjectsService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
  ) {}

  /**
   * Lead ghi kết quả đo (thay toàn bộ). Tầng giữ `level` thì giữ ảnh; tầng bị bỏ thì xóa kèm ảnh.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION`
   * @throws RequestValidationError tầng trùng `level`, phòng trùng tên trong một tầng
   */
  async recordMeasurement(
    id: string,
    actor: AuthUser,
    input: MeasurementInput,
  ): Promise<SiteSurvey> {
    const { project } = await this.surveyService.getWritable(id, actor);
    this.projects.assertProjectLead(project, actor);
    this.assertValidFloors(input.floors);

    const removedKeys = await this.uow.run(async () => {
      const survey = await this.surveyService.lockSurvey(id);
      const { floors, note, ...fields } = input;
      survey.recordMeasurement({ ...fields, leadNote: note });
      await this.surveys.save(survey);

      const existing = await this.surveys.findFloors(id);
      const updated: SiteSurveyFloor[] = [];
      const created: NewSiteSurveyFloor[] = [];
      for (const f of floors) {
        const values = {
          name: f.name,
          floorHeightMm: f.floorHeightMm ?? DEFAULT_FLOOR_HEIGHT_MM,
          measuredArea: f.measuredArea,
          note: f.note,
          rooms: f.rooms,
        };
        const row = existing.find((e) => e.level === f.level);
        if (row) updated.push(Object.assign(row, values));
        else created.push({ ...values, surveyId: id, level: f.level });
      }
      const removed = existing.filter(
        (e) => !floors.some((f) => f.level === e.level),
      );
      await this.surveys.deleteFloors(removed.map((r) => r.id));
      await this.surveys.saveFloors(updated);
      await this.surveys.createFloors(created);
      return removed.flatMap((r) => r.photos.map((p) => p.key));
    });
    await this.deleteFilesQuietly(removedKeys);
    return this.surveyService.getSurveyOrThrow(id);
  }

  /**
   * Lead thêm ảnh hiện trạng cho một tầng (PNG/JPEG/WebP ≤ 10 MB, nhận diện bằng magic bytes). Trả mọi ảnh của tầng.
   * File lưu trước, ghi DB sau; ghi lỗi thì xóa file vừa lưu.
   * @throws NotFoundError `SITE_SURVEY_FLOOR_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `INVALID_SURVEY_PHOTO` | `SURVEY_PHOTO_LIMIT_REACHED` | `INVALID_SITE_SURVEY_STATUS_TRANSITION`
   */
  async addPhotos(
    floorId: string,
    actor: AuthUser,
    files: readonly UploadedFileData[],
  ): Promise<SurveyPhoto[]> {
    const floor = await this.getFloorOrThrow(floorId);
    const { survey, project } = await this.surveyService.getWritable(
      floor.surveyId,
      actor,
      () => this.floorNotFound(floorId),
    );
    this.projects.assertProjectLead(project, actor);
    survey.assertMeasurementEditable();
    if (!files.length) {
      throw new RequestValidationError([
        {
          field: 'files',
          errors: ['Cần ít nhất một ảnh (multipart field `files`)'],
        },
      ]);
    }
    const now = this.clock.now().toISOString();
    const photos = files.map((file) => {
      const type =
        file.size <= MAX_SURVEY_PHOTO_BYTES
          ? detectImageType(file.buffer)
          : null;
      if (!type) throw invalidSurveyPhoto();
      const id = randomUUID();
      const photo: SurveyPhoto = {
        id,
        key: `site-surveys/${survey.id}/${floor.id}/${id}.${type.ext}`,
        fileName: this.safeFileName(file.originalname, `${id}.${type.ext}`),
        mimeType: type.contentType,
        sizeBytes: file.size,
        uploadedAt: now,
      };
      return { photo, data: file.buffer };
    });
    this.assertPhotoLimit(floor, photos.length);

    const saved: string[] = [];
    try {
      for (const { photo, data } of photos) {
        await this.storage.save(photo.key, data, photo.mimeType);
        saved.push(photo.key);
      }
      return await this.uow.run(async () => {
        (
          await this.surveyService.lockSurvey(survey.id)
        ).assertMeasurementEditable();
        const current = await this.getFloorOrThrow(floorId);
        this.assertPhotoLimit(current, photos.length);
        current.photos = [...current.photos, ...photos.map((p) => p.photo)];
        await this.surveys.saveFloors([current]);
        return current.photos;
      });
    } catch (error) {
      await this.deleteFilesQuietly(saved);
      throw error;
    }
  }

  /** @throws NotFoundError `SITE_SURVEY_FLOOR_NOT_FOUND` | `SURVEY_PHOTO_NOT_FOUND` */
  async getPhoto(
    floorId: string,
    photoId: string,
    actor: AuthUser,
  ): Promise<SurveyPhotoFile> {
    const floor = await this.getFloorOrThrow(floorId);
    await this.surveyService.getViewable(floor.surveyId, actor, () =>
      this.floorNotFound(floorId),
    );
    const photo = floor.photos.find((p) => p.id === photoId);
    const data = photo ? await this.storage.read(photo.key) : null;
    if (!photo || !data) throw this.photoNotFound(photoId);
    return { data, contentType: photo.mimeType, fileName: photo.fileName };
  }

  /**
   * Lead xóa một ảnh (SCHEDULED | REJECTED).
   * @throws NotFoundError `SITE_SURVEY_FLOOR_NOT_FOUND` | `SURVEY_PHOTO_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION`
   */
  async deletePhoto(
    floorId: string,
    photoId: string,
    actor: AuthUser,
  ): Promise<void> {
    const floor = await this.getFloorOrThrow(floorId);
    const { project } = await this.surveyService.getWritable(
      floor.surveyId,
      actor,
      () => this.floorNotFound(floorId),
    );
    this.projects.assertProjectLead(project, actor);
    const key = await this.uow.run(async () => {
      (
        await this.surveyService.lockSurvey(floor.surveyId)
      ).assertMeasurementEditable();
      const current = await this.getFloorOrThrow(floorId);
      const photo = current.photos.find((p) => p.id === photoId);
      if (!photo) throw this.photoNotFound(photoId);
      current.photos = current.photos.filter((p) => p.id !== photoId);
      await this.surveys.saveFloors([current]);
      return photo.key;
    });
    await this.deleteFilesQuietly([key]);
  }

  /**
   * Lead nộp kết quả → SUBMITTED (chờ customer xác nhận). Cần ≥ 1 tầng, mỗi tầng ≥ 1 ảnh, đã ghi số phòng ngủ / WC.
   * Tính `measured_total_area` = tổng diện tích các tầng. Commit xong email customer.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `SURVEY_INCOMPLETE` | `INVALID_SITE_SURVEY_STATUS_TRANSITION`
   */
  async submit(id: string, actor: AuthUser): Promise<SiteSurvey> {
    const { project } = await this.surveyService.getWritable(id, actor);
    this.projects.assertProjectLead(project, actor);
    await this.uow.run(async () => {
      const survey = await this.surveyService.lockSurvey(id);
      survey.assertMeasurementEditable();
      const floors = await this.surveys.findFloors(id);
      const total = this.assertComplete(survey, floors);
      survey.submit(total, this.clock.now());
      await this.surveys.save(survey);
    });
    const survey = await this.surveyService.getSurveyOrThrow(id);
    await this.surveyService.notifyCustomer(project, (_, base) =>
      siteSurveySubmittedEmail({
        ...base,
        totalArea: survey.measuredTotalArea ?? '0',
        floorCount: survey.floors?.length ?? 0,
      }),
    );
    return survey;
  }

  // ---------- Private ----------

  /**
   * Đủ kết quả để nộp; trả tổng diện tích (string 2 chữ số thập phân).
   * @throws BusinessRuleError `SURVEY_INCOMPLETE`
   */
  private assertComplete(
    survey: SiteSurvey,
    floors: readonly SiteSurveyFloor[],
  ): string {
    const missingPhotoLevels = floors
      .filter((f) => !f.photos.length)
      .map((f) => f.level);
    const measured =
      survey.bedroomCount !== null && survey.bathroomCount !== null;
    if (!floors.length || missingPhotoLevels.length || !measured) {
      throw new BusinessRuleError(
        'SURVEY_INCOMPLETE',
        'Chưa đủ kết quả khảo sát: cần số đo ít nhất một tầng, số phòng ngủ / WC và ảnh cho mọi tầng',
        {
          floorCount: floors.length,
          missingPhotoLevels,
          measurementRecorded: measured,
        },
      );
    }
    const total = floors.reduce(
      (sum, f) => sum.plus(f.measuredArea),
      new Decimal(0),
    );
    if (total.gt(MAX_TOTAL_AREA)) {
      throw new BusinessRuleError(
        'SURVEY_INCOMPLETE',
        'Tổng diện tích các tầng vượt giới hạn 999999.99 m²',
        { totalArea: total.toFixed(2) },
      );
    }
    return total.toFixed(2);
  }

  /** @throws RequestValidationError tầng trùng `level`, phòng trùng tên trong tầng */
  private assertValidFloors(floors: readonly SurveyFloorInput[]): void {
    const errors: string[] = [];
    if (new Set(floors.map((f) => f.level)).size !== floors.length) {
      errors.push('Mỗi tầng (level) chỉ xuất hiện một lần');
    }
    for (const f of floors) {
      const names = f.rooms.map((r) => r.name.toLowerCase());
      if (new Set(names).size !== names.length) {
        errors.push(`Tầng ${f.level}: tên phòng bị trùng`);
      }
    }
    if (errors.length) {
      throw new RequestValidationError([{ field: 'floors', errors }]);
    }
  }

  /** @throws BusinessRuleError `SURVEY_PHOTO_LIMIT_REACHED` */
  private assertPhotoLimit(floor: SiteSurveyFloor, adding: number): void {
    if (floor.photos.length + adding > MAX_PHOTOS_PER_FLOOR) {
      throw new BusinessRuleError(
        'SURVEY_PHOTO_LIMIT_REACHED',
        `Mỗi tầng tối đa ${MAX_PHOTOS_PER_FLOOR} ảnh`,
        { floorId: floor.id, current: floor.photos.length, adding },
      );
    }
  }

  private async getFloorOrThrow(id: string): Promise<SiteSurveyFloor> {
    const floor = await this.surveys.findFloorById(id);
    if (!floor) throw this.floorNotFound(id);
    return floor;
  }

  private floorNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'SITE_SURVEY_FLOOR_NOT_FOUND',
      'Không tìm thấy tầng trong kết quả khảo sát',
      { floorId: id },
    );
  }

  private photoNotFound(id: string): NotFoundError {
    return new NotFoundError('SURVEY_PHOTO_NOT_FOUND', 'Không tìm thấy ảnh', {
      photoId: id,
    });
  }

  /** Tên file hiển thị: bỏ ký tự phá header / đường dẫn; rỗng → `fallback`. */
  private safeFileName(original: string, fallback: string): string {
    const name = original
      .replace(/[\\/"\r\n]/g, '_')
      .trim()
      .slice(0, 200);
    return name || fallback;
  }

  private async deleteFilesQuietly(keys: readonly string[]): Promise<void> {
    for (const key of keys) {
      try {
        await this.storage.delete(key);
      } catch (error) {
        this.logger.warn(
          `Không xóa được file ${key}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }
}
