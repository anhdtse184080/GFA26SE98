import {
  Check,
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
  Unique,
} from 'typeorm';
import type { RoomType } from '../../apartments/entities/room.entity.js';
import { SiteSurvey } from './site-survey.entity.js';

/** Phòng Lead ghi nhận ở một tầng (JSONB `rooms`). `area`: m², string 2 chữ số thập phân. */
export interface SurveyRoom {
  name: string;
  roomType: RoomType;
  area: string | null;
  purpose: string | null;
}

/** Ảnh hiện trạng (JSONB `photos`); file nằm trên FileStorage theo `key`. */
export interface SurveyPhoto {
  id: string;
  key: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  uploadedAt: string;
}

/** Tối đa số ảnh của một tầng. */
export const MAX_PHOTOS_PER_FLOOR = 30;

/** Kết quả đo của một tầng trong lượt khảo sát. Tầng của căn (`floors`) tạo / cập nhật khi customer xác nhận. */
@Entity({ name: 'site_survey_floors' })
@Unique('uq_site_survey_floors_survey_id_level', ['surveyId', 'level'])
@Check('chk_site_survey_floors_floor_height_mm', '"floor_height_mm" > 0')
@Check('chk_site_survey_floors_measured_area', '"measured_area" > 0')
export class SiteSurveyFloor {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_site_survey_floors',
  })
  id: string;

  @Column({ name: 'survey_id', type: 'uuid' })
  surveyId: string;

  @ManyToOne(() => SiteSurvey, (survey) => survey.floors, { nullable: false })
  @JoinColumn({
    name: 'survey_id',
    foreignKeyConstraintName: 'fk_site_survey_floors_survey_id',
  })
  survey?: Relation<SiteSurvey>;

  /** 1 = tầng trệt; âm = tầng hầm. UQ theo lượt khảo sát. */
  @Column({ name: 'level', type: 'int' })
  level: number;

  @Column({ name: 'name', type: 'varchar', length: 100 })
  name: string;

  @Column({ name: 'floor_height_mm', type: 'int', default: 3000 })
  floorHeightMm: number;

  /** m², NUMERIC(8,2) → string. */
  @Column({ name: 'measured_area', type: 'numeric', precision: 8, scale: 2 })
  measuredArea: string;

  @Column({ name: 'note', type: 'varchar', length: 1000, nullable: true })
  note: string | null;

  @Column({ name: 'rooms', type: 'jsonb', default: () => "'[]'" })
  rooms: SurveyRoom[];

  @Column({ name: 'photos', type: 'jsonb', default: () => "'[]'" })
  photos: SurveyPhoto[];
}
