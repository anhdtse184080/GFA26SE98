import type { PropertyType } from '../../apartments/entities/apartment.entity.js';
import type { RoomType } from '../../apartments/entities/room.entity.js';
import type {
  SiteSurveyFloor,
  SurveyPhoto,
} from '../entities/site-survey-floor.entity.js';
import type {
  ProposedSlot,
  SiteSurvey,
  SiteSurveyStatus,
} from '../entities/site-survey.entity.js';

export class SurveyPhotoResponseDto {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;

  static from(photo: SurveyPhoto): SurveyPhotoResponseDto {
    return Object.assign(new SurveyPhotoResponseDto(), {
      id: photo.id,
      fileName: photo.fileName,
      mimeType: photo.mimeType,
      sizeBytes: photo.sizeBytes,
      uploadedAt: photo.uploadedAt,
    });
  }
}

export class SurveyPhotoListResponseDto {
  items: SurveyPhotoResponseDto[];

  static from(photos: readonly SurveyPhoto[]): SurveyPhotoListResponseDto {
    return Object.assign(new SurveyPhotoListResponseDto(), {
      items: photos.map((p) => SurveyPhotoResponseDto.from(p)),
    });
  }
}

export class SurveyRoomResponseDto {
  name: string;
  roomType: RoomType;
  /** m², string 2 chữ số thập phân; null = chưa đo */
  area: string | null;
  purpose: string | null;
}

export class SiteSurveyFloorResponseDto {
  /** Id dòng tầng của lượt khảo sát (dùng cho route ảnh `/site-survey-floors/:id/photos`) */
  id: string;
  level: number;
  name: string;
  floorHeightMm: number;
  /** m², string 2 chữ số thập phân */
  measuredArea: string;
  note: string | null;
  rooms: SurveyRoomResponseDto[];
  /** Tải ảnh: `GET /site-survey-floors/:id/photos/:photoId` */
  photos: SurveyPhotoResponseDto[];

  static from(floor: SiteSurveyFloor): SiteSurveyFloorResponseDto {
    return Object.assign(new SiteSurveyFloorResponseDto(), {
      id: floor.id,
      level: floor.level,
      name: floor.name,
      floorHeightMm: floor.floorHeightMm,
      measuredArea: floor.measuredArea,
      note: floor.note,
      rooms: floor.rooms.map((r) => ({ ...r })),
      photos: floor.photos.map((p) => SurveyPhotoResponseDto.from(p)),
    });
  }
}

export class ScheduledSlotResponseDto {
  startAt: Date;
  endAt: Date;
  /** Vị trí trong `proposedSlots` nếu Lead chọn một khung khách đăng ký; null khi Lead dời sang giờ khác */
  slotIndex: number | null;

  static from(survey: SiteSurvey): ScheduledSlotResponseDto | null {
    const { scheduledAt: startAt, scheduledEndAt: endAt } = survey;
    if (!startAt || !endAt) return null;
    const index = survey.proposedSlots.findIndex(
      (s) =>
        new Date(s.startAt).getTime() === startAt.getTime() &&
        new Date(s.endAt).getTime() === endAt.getTime(),
    );
    return Object.assign(new ScheduledSlotResponseDto(), {
      startAt,
      endAt,
      slotIndex: index >= 0 ? index : null,
    });
  }
}

export class SiteSurveyResponseDto {
  id: string;
  projectId: string;
  /** REQUESTED (chờ Lead chốt giờ) → SCHEDULED → SUBMITTED (chờ khách xác nhận) → CONFIRMED; REJECTED (khách yêu cầu sửa); CANCELLED */
  status: SiteSurveyStatus;
  /** 1–3 khung khách đã đăng ký (giữ nguyên sau khi Lead chốt) */
  proposedSlots: ProposedSlot[];
  customerNote: string | null;
  /** Lịch Lead đã chốt; null khi chưa chốt (hoặc khách vừa đổi khung giờ) */
  scheduledSlot: ScheduledSlotResponseDto | null;
  scheduledById: string | null;
  propertyType: PropertyType;
  buildingName: string;
  address: string;
  tower: string | null;
  unitNo: string;
  floorNo: number | null;
  layoutCode: string | null;
  /** Trường cũ, không còn nhập (Lead chỉ khảo sát theo tầng) */
  bedroomCount: number | null;
  /** Trường cũ, không còn nhập */
  bathroomCount: number | null;
  /** Tổng diện tích đo (m²), có khi Lead nộp */
  measuredTotalArea: string | null;
  leadNote: string | null;
  rejectionReason: string | null;
  cancelReason: string | null;
  cancelledById: string | null;
  /** Căn hộ tạo / cập nhật khi khách xác nhận */
  apartmentId: string | null;
  submittedAt: Date | null;
  confirmedAt: Date | null;
  cancelledAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  /** Xếp theo `level` */
  floors: SiteSurveyFloorResponseDto[];

  /** `survey` phải được tải kèm `floors`. */
  static from(survey: SiteSurvey): SiteSurveyResponseDto {
    if (!survey.floors)
      throw new Error('SiteSurvey must be loaded with floors');
    return Object.assign(new SiteSurveyResponseDto(), {
      id: survey.id,
      projectId: survey.projectId,
      status: survey.status,
      proposedSlots: survey.proposedSlots,
      customerNote: survey.customerNote,
      scheduledSlot: ScheduledSlotResponseDto.from(survey),
      scheduledById: survey.scheduledById,
      propertyType: survey.propertyType,
      buildingName: survey.buildingName,
      address: survey.address,
      tower: survey.tower,
      unitNo: survey.unitNo,
      floorNo: survey.floorNo,
      layoutCode: survey.layoutCode,
      bedroomCount: survey.bedroomCount,
      bathroomCount: survey.bathroomCount,
      measuredTotalArea: survey.measuredTotalArea,
      leadNote: survey.leadNote,
      rejectionReason: survey.rejectionReason,
      cancelReason: survey.cancelReason,
      cancelledById: survey.cancelledById,
      apartmentId: survey.apartmentId,
      submittedAt: survey.submittedAt,
      confirmedAt: survey.confirmedAt,
      cancelledAt: survey.cancelledAt,
      createdAt: survey.createdAt,
      updatedAt: survey.updatedAt,
      floors: [...survey.floors]
        .sort((a, b) => a.level - b.level)
        .map((f) => SiteSurveyFloorResponseDto.from(f)),
    });
  }
}

export class SiteSurveyListResponseDto {
  /** Mới nhất trước (kể cả lượt đã hủy) */
  items: SiteSurveyResponseDto[];

  static from(surveys: readonly SiteSurvey[]): SiteSurveyListResponseDto {
    return Object.assign(new SiteSurveyListResponseDto(), {
      items: surveys.map((s) => SiteSurveyResponseDto.from(s)),
    });
  }
}
