import { Injectable } from '@nestjs/common';
import { In } from 'typeorm';
import { isUniqueViolation } from '../../database/postgres/unique-violation.js';
import { TransactionContext } from '../../database/transaction-context.js';
import { SiteSurveyFloor } from './entities/site-survey-floor.entity.js';
import { SiteSurvey } from './entities/site-survey.entity.js';

export type NewSiteSurvey = Pick<
  SiteSurvey,
  | 'projectId'
  | 'requestedById'
  | 'proposedSlots'
  | 'customerNote'
  | 'propertyType'
  | 'buildingName'
  | 'address'
  | 'tower'
  | 'unitNo'
  | 'floorNo'
>;

export type NewSiteSurveyFloor = Pick<
  SiteSurveyFloor,
  | 'surveyId'
  | 'level'
  | 'name'
  | 'floorHeightMm'
  | 'measuredArea'
  | 'note'
  | 'rooms'
>;

/** `site_surveys` + `site_survey_floors`. Lượt khảo sát không xóa (hủy = CANCELLED); dòng tầng xóa được khi Lead sửa số đo. */
@Injectable()
export class SiteSurveysRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(SiteSurvey);
  }

  private get floorRepo() {
    return this.tx.manager.getRepository(SiteSurveyFloor);
  }

  /** Kèm `floors` (xếp theo `level`). */
  findById(id: string): Promise<SiteSurvey | null> {
    return this.repo.findOne({
      where: { id },
      relations: { floors: true },
      order: { floors: { level: 'ASC' } },
    });
  }

  /** Khóa dòng (FOR UPDATE), không kèm quan hệ. */
  findByIdForUpdate(id: string): Promise<SiteSurvey | null> {
    return this.repo.findOne({
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
  }

  /** Mọi lượt của dự án (kể cả đã hủy), mới nhất trước; kèm `floors`. */
  findByProject(projectId: string): Promise<SiteSurvey[]> {
    return this.repo.find({
      where: { projectId },
      relations: { floors: true },
      order: { createdAt: 'DESC', floors: { level: 'ASC' } },
    });
  }

  /** Lượt `CONFIRMED` của dự án (tối đa 1 vì mỗi dự án chỉ 1 lượt chưa hủy); kèm `floors`. */
  findConfirmedByProject(projectId: string): Promise<SiteSurvey | null> {
    return this.repo.findOne({
      where: { projectId, status: 'CONFIRMED' },
      relations: { floors: true },
      order: { floors: { level: 'ASC' } },
    });
  }

  /** Dự án đã có lượt chưa hủy → `null` (`uq_site_surveys_project_id_active`). */
  async createIfNoActive(survey: NewSiteSurvey): Promise<SiteSurvey | null> {
    try {
      return await this.repo.save(this.repo.create(survey));
    } catch (error) {
      if (isUniqueViolation(error, 'uq_site_surveys_project_id_active')) {
        return null;
      }
      throw error;
    }
  }

  /** Chỉ ghi cột của `site_surveys` (không lưu lan sang `floors`). */
  async save(survey: SiteSurvey): Promise<void> {
    await this.repo.save(
      Object.assign(new SiteSurvey(), survey, { floors: undefined }),
    );
  }

  findFloors(surveyId: string): Promise<SiteSurveyFloor[]> {
    return this.floorRepo.find({
      where: { surveyId },
      order: { level: 'ASC' },
    });
  }

  findFloorById(id: string): Promise<SiteSurveyFloor | null> {
    return this.floorRepo.findOne({ where: { id } });
  }

  createFloors(
    floors: readonly NewSiteSurveyFloor[],
  ): Promise<SiteSurveyFloor[]> {
    if (!floors.length) return Promise.resolve([]);
    return this.floorRepo.save(floors.map((f) => this.floorRepo.create(f)));
  }

  async saveFloors(floors: readonly SiteSurveyFloor[]): Promise<void> {
    if (floors.length) await this.floorRepo.save([...floors]);
  }

  async deleteFloors(ids: readonly string[]): Promise<void> {
    if (ids.length) await this.floorRepo.delete({ id: In([...ids]) });
  }
}
