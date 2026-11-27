import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  RequestValidationError,
} from '../../common/errors/index.js';
import type { MailContent } from '../../common/mail-templates/mail-layout.js';
import {
  siteSurveyCancelledEmail,
  siteSurveyRequestedEmail,
  siteSurveyReviewedEmail,
  siteSurveyScheduledEmail,
} from '../../common/mail-templates/site-survey.template.js';
import { CLOCK, type Clock } from '../../common/ports/clock.js';
import { MAILER, type Mailer } from '../../common/ports/mailer.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { ApartmentsService } from '../apartments/apartments.service.js';
import type { Project } from '../projects/entities/project.entity.js';
import { ProjectsService } from '../projects/projects.service.js';
import type { User } from '../users/entities/user.entity.js';
import type {
  ProposedSlot,
  SiteSurvey,
  SurveyLocation,
} from './entities/site-survey.entity.js';
import { SiteSurveysRepository } from './site-surveys.repository.js';

export interface BookSurveyInput extends SurveyLocation {
  proposedSlots: ProposedSlot[];
  note: string | null;
}

/** `undefined` = giữ nguyên. */
export interface UpdateBookingInput extends Partial<SurveyLocation> {
  proposedSlots?: ProposedSlot[];
  note?: string | null;
}

/** Lead chốt giờ: `slotIndex` hoặc `startAt` + `endAt`. */
export interface ScheduleInput {
  slotIndex?: number;
  startAt?: string;
  endAt?: string;
}

/** Lượt khảo sát + dự án của nó. */
export interface SurveyContext {
  survey: SiteSurvey;
  project: Project;
}

/** Ghi chú của Lead trong lượt khảo sát đã xác nhận (bối cảnh trợ lý AI). Không có `customer_note` (ghi chú hẹn lịch). */
export interface SurveyNotes {
  leadNote: string | null;
  floors: { level: number; name: string; note: string | null }[];
}

/** Nội dung email theo người nhận. */
export type SurveyMailBuilder = (
  to: User,
  base: { fullName: string; projectCode: string; projectTitle: string },
) => MailContent;

/**
 * Khảo sát hiện trạng (DB_CONTEXT v12, trước hợp đồng, dự án DRAFT chưa có căn), phần lịch hẹn và duyệt kết quả:
 * - Customer của dự án đặt lịch (1–3 khung giờ + địa chỉ sơ bộ), đổi lịch; dự án phải đã có Lead.
 * - Lead chốt / dời giờ. Customer, Lead, Staff phụ trách, Admin hủy lịch.
 * - Customer xác nhận kết quả Lead nộp → trong một transaction: tạo / cập nhật căn hộ + tầng + phòng, gắn căn vào dự án;
 *   hoặc từ chối kèm lý do → Lead sửa và nộp lại.
 * Lead ghi số đo, ảnh, nộp: `SiteSurveyMeasurementsService` (tách vì vượt ~600 dòng). Email gửi sau commit; lỗi chỉ ghi log.
 */
@Injectable()
export class SiteSurveysService {
  private readonly logger = new Logger(SiteSurveysService.name);

  constructor(
    private readonly surveys: SiteSurveysRepository,
    private readonly projects: ProjectsService,
    private readonly apartments: ApartmentsService,
    private readonly uow: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MAILER) private readonly mailer: Mailer,
  ) {}

  // ---------- Đọc ----------

  /** @throws NotFoundError `PROJECT_NOT_FOUND` */
  async listByProject(
    projectId: string,
    actor: AuthUser,
  ): Promise<SiteSurvey[]> {
    await this.projects.getAccessibleProject(projectId, actor);
    return this.surveys.findByProject(projectId);
  }

  /** @throws NotFoundError `SITE_SURVEY_NOT_FOUND` */
  async get(id: string, actor: AuthUser): Promise<SiteSurvey> {
    return (await this.getViewable(id, actor)).survey;
  }

  // ---------- Customer: đặt lịch ----------

  /**
   * Customer của dự án đặt lịch khảo sát → REQUESTED. Commit xong email Lead + Staff phụ trách.
   * @throws NotFoundError `PROJECT_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `PROJECT_NOT_EDITABLE` | `PROJECT_ALREADY_SURVEYED` | `DESIGNER_NOT_ASSIGNED`
   * @throws ConflictError `SITE_SURVEY_EXISTS`
   * @throws RequestValidationError khung giờ sai
   */
  async book(
    projectId: string,
    actor: AuthUser,
    input: BookSurveyInput,
  ): Promise<SiteSurvey> {
    const project = await this.projects.getAccessibleProject(projectId, actor);
    this.assertProjectCustomer(project, actor);
    project.assertAwaitingSurvey();
    if (!project.designerId) {
      throw new BusinessRuleError(
        'DESIGNER_NOT_ASSIGNED',
        'Dự án chưa được giao designer để khảo sát',
        { projectId },
      );
    }
    const created = await this.surveys.createIfNoActive({
      projectId,
      requestedById: actor.id,
      proposedSlots: this.normalizeSlots(input.proposedSlots),
      customerNote: input.note,
      propertyType: input.propertyType,
      buildingName: input.buildingName,
      address: input.address,
      tower: input.tower,
      unitNo: input.unitNo,
      floorNo: input.floorNo,
    });
    if (!created) {
      throw new ConflictError(
        'SITE_SURVEY_EXISTS',
        'Dự án đã có lịch khảo sát đang hiệu lực, hãy đổi lịch hoặc hủy lịch đó',
        { projectId },
      );
    }
    const survey = await this.getSurveyOrThrow(created.id);
    await this.notifyRequested(project, survey);
    return survey;
  }

  /**
   * Customer đổi khung giờ (→ REQUESTED, chờ Lead chốt lại) và/hoặc sửa địa chỉ sơ bộ; chỉ khi REQUESTED | SCHEDULED.
   * @throws NotFoundError `SITE_SURVEY_NOT_FOUND`
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION` | `PROJECT_NOT_EDITABLE`
   */
  async updateBooking(
    id: string,
    actor: AuthUser,
    input: UpdateBookingInput,
  ): Promise<SiteSurvey> {
    const { project } = await this.getWritable(id, actor);
    this.assertProjectCustomer(project, actor);
    const { proposedSlots, note, ...location } = input;
    const slots = proposedSlots ? this.normalizeSlots(proposedSlots) : null;
    await this.uow.run(async () => {
      const survey = await this.lockSurvey(id);
      survey.updateLocation(location, note);
      if (slots) survey.propose(slots);
      await this.surveys.save(survey);
    });
    const survey = await this.getSurveyOrThrow(id);
    if (slots) await this.notifyRequested(project, survey);
    return survey;
  }

  // ---------- Lead: chốt giờ ----------

  /**
   * Lead chốt giờ khảo sát → SCHEDULED: chọn một khung khách đề xuất (`slotIndex`) hoặc dời sang giờ khác
   * (`startAt` + `endAt`), ghi vào `scheduledAt` / `scheduledEndAt`; `proposedSlots` giữ nguyên. Commit xong email customer.
   * @throws ForbiddenError `NOT_PROJECT_DESIGNER`
   * @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION`
   * @throws RequestValidationError thiếu / thừa tham số, `slotIndex` không có, giờ ở quá khứ
   */
  async schedule(
    id: string,
    actor: AuthUser,
    input: ScheduleInput,
  ): Promise<SiteSurvey> {
    const { project } = await this.getWritable(id, actor);
    this.projects.assertProjectLead(project, actor);
    const { slotIndex, startAt, endAt } = input;
    const custom = startAt !== undefined || endAt !== undefined;
    if ((slotIndex === undefined) === !custom) {
      throw new RequestValidationError([
        {
          field: 'slotIndex',
          errors: ['Gửi slotIndex (chọn khung) hoặc startAt + endAt (dời giờ)'],
        },
      ]);
    }
    let customSlot: ProposedSlot | null = null;
    if (custom) {
      if (startAt === undefined || endAt === undefined) {
        throw new RequestValidationError([
          { field: 'endAt', errors: ['Dời giờ cần cả startAt và endAt'] },
        ]);
      }
      [customSlot] = this.normalizeSlots([{ startAt, endAt }], '');
    }
    const slot = await this.uow.run(async () => {
      const survey = await this.lockSurvey(id);
      const chosen =
        customSlot ?? this.pickProposedSlot(survey, slotIndex ?? 0);
      survey.schedule(chosen, actor.id);
      await this.surveys.save(survey);
      return chosen;
    });
    const survey = await this.getSurveyOrThrow(id);
    await this.notifyCustomer(project, (_, base) =>
      siteSurveyScheduledEmail({
        ...base,
        scheduledAt: slot.startAt,
        endAt: slot.endAt,
        address: survey.address,
        designerName: project.designer?.user?.fullName ?? 'của công ty',
      }),
    );
    return survey;
  }

  // ---------- Customer: xác nhận / từ chối ----------

  /**
   * Customer xác nhận kết quả → CONFIRMED. Trong một transaction: tạo căn mới (hoặc cập nhật căn trùng tên chung cư,
   * tòa, mã căn của khách) kèm tầng + phòng theo số đo, gắn căn vào dự án. Commit xong email Lead + Staff.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION` | `PROJECT_NOT_EDITABLE` | `PROJECT_ALREADY_SURVEYED`
   * @throws ConflictError `APARTMENT_HAS_ACTIVE_PROJECT`
   */
  async confirm(id: string, actor: AuthUser): Promise<SiteSurvey> {
    const { project } = await this.getWritable(id, actor);
    this.assertProjectCustomer(project, actor);
    await this.uow.run(async () => {
      const survey = await this.lockSurvey(id);
      survey.assertStatusIn(['SUBMITTED']);
      (
        await this.projects.getProjectOrThrow(project.id)
      ).assertAwaitingSurvey();
      const floors = await this.surveys.findFloors(id);
      const apartmentId = await this.apartments.upsertFromSurvey(
        project.customerId,
        {
          propertyType: survey.propertyType,
          buildingName: survey.buildingName,
          address: survey.address,
          tower: survey.tower,
          unitNo: survey.unitNo,
          floorNo: survey.floorNo,
          layoutCode: survey.layoutCode,
          netArea: survey.measuredTotalArea ?? '0',
          bedroomCount: survey.bedroomCount,
          bathroomCount: survey.bathroomCount,
          floors: floors.map((f) => ({
            level: f.level,
            name: f.name,
            floorHeightMm: f.floorHeightMm,
            rooms: f.rooms.map((r) => ({ ...r })),
          })),
        },
      );
      await this.projects.attachSurveyedApartment(project.id, apartmentId);
      survey.confirm(apartmentId, this.clock.now());
      await this.surveys.save(survey);
    });
    await this.notifyReviewed(project, true, null);
    return this.getSurveyOrThrow(id);
  }

  /**
   * Customer từ chối kết quả kèm lý do → REJECTED (Lead sửa và nộp lại). Commit xong email Lead + Staff.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER`
   * @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION`
   */
  async reject(
    id: string,
    actor: AuthUser,
    reason: string,
  ): Promise<SiteSurvey> {
    const { project } = await this.getWritable(id, actor);
    this.assertProjectCustomer(project, actor);
    await this.uow.run(async () => {
      const survey = await this.lockSurvey(id);
      survey.reject(reason);
      await this.surveys.save(survey);
    });
    await this.notifyReviewed(project, false, reason);
    return this.getSurveyOrThrow(id);
  }

  // ---------- Hủy ----------

  /**
   * Hủy lịch (REQUESTED | SCHEDULED): customer của dự án, Lead, Staff phụ trách hoặc Admin. Email các bên còn lại.
   * @throws ForbiddenError `NOT_PROJECT_CUSTOMER` | `NOT_PROJECT_DESIGNER` | `NOT_PROJECT_STAFF` | `FORBIDDEN`
   * @throws BusinessRuleError `INVALID_SITE_SURVEY_STATUS_TRANSITION`
   */
  async cancel(
    id: string,
    actor: AuthUser,
    reason: string,
  ): Promise<SiteSurvey> {
    const { project } = await this.getWritable(id, actor);
    switch (actor.role) {
      case 'CUSTOMER':
        this.assertProjectCustomer(project, actor);
        break;
      case 'DESIGNER':
        this.projects.assertProjectLead(project, actor);
        break;
      case 'STAFF':
      case 'ADMIN':
        await this.projects.getManagedProject(project.id, actor);
        break;
      default:
        throw new ForbiddenError(
          'FORBIDDEN',
          'Không đủ quyền hủy lịch khảo sát',
        );
    }
    await this.uow.run(async () => {
      const survey = await this.lockSurvey(id);
      survey.cancel(actor.id, reason, this.clock.now());
      await this.surveys.save(survey);
    });
    const actorName =
      [project.customer, project.staff, project.designer?.user].find(
        (u) => u?.id === actor.id,
      )?.fullName ?? 'Quản trị viên';
    await this.notifyParties(project, actor.id, (_, base) =>
      siteSurveyCancelledEmail({
        ...base,
        cancelledByName: actorName,
        reason,
      }),
    );
    return this.getSurveyOrThrow(id);
  }

  // ---------- Dùng chung với SiteSurveyMeasurementsService ----------

  /**
   * Survey + dự án mà actor xem được (không xem được → `notFound()`, mặc định 404 SITE_SURVEY_NOT_FOUND).
   * @throws NotFoundError `SITE_SURVEY_NOT_FOUND`
   */
  async getViewable(
    id: string,
    actor: AuthUser,
    notFound: () => NotFoundError = () => this.surveyNotFound(id),
  ): Promise<SurveyContext> {
    const survey = await this.surveys.findById(id);
    if (!survey) throw notFound();
    try {
      const project = await this.projects.getAccessibleProject(
        survey.projectId,
        actor,
      );
      return { survey, project };
    } catch (error) {
      if (error instanceof NotFoundError) throw notFound();
      throw error;
    }
  }

  /**
   * Như `getViewable`, thêm điều kiện dự án còn chờ khảo sát (DRAFT, chưa có căn).
   * @throws BusinessRuleError `PROJECT_NOT_EDITABLE` | `PROJECT_ALREADY_SURVEYED`
   */
  async getWritable(
    id: string,
    actor: AuthUser,
    notFound?: () => NotFoundError,
  ): Promise<SurveyContext> {
    const context = await this.getViewable(id, actor, notFound);
    context.project.assertAwaitingSurvey();
    return context;
  }

  /** Kèm `floors`. @throws NotFoundError `SITE_SURVEY_NOT_FOUND` */
  async getSurveyOrThrow(id: string): Promise<SiteSurvey> {
    const survey = await this.surveys.findById(id);
    if (!survey) throw this.surveyNotFound(id);
    return survey;
  }

  /**
   * Ghi chú của Lead (chung + từng tầng) trong lượt `CONFIRMED` của dự án, cho prompt trợ lý AI. Chưa xác nhận → `null`.
   * Không kiểm tra quyền (caller đã kiểm quyền xem dự án).
   */
  async findConfirmedSurveyNotes(
    projectId: string,
  ): Promise<SurveyNotes | null> {
    const survey = await this.surveys.findConfirmedByProject(projectId);
    if (!survey) return null;
    return {
      leadNote: survey.leadNote,
      floors: (survey.floors ?? []).map((f) => ({
        level: f.level,
        name: f.name,
        note: f.note,
      })),
    };
  }

  /** Khóa dòng survey; gọi trong transaction. @throws NotFoundError `SITE_SURVEY_NOT_FOUND` */
  async lockSurvey(id: string): Promise<SiteSurvey> {
    const survey = await this.surveys.findByIdForUpdate(id);
    if (!survey) throw this.surveyNotFound(id);
    return survey;
  }

  /** Email customer của dự án; lỗi gửi chỉ ghi log. */
  async notifyCustomer(
    project: Project,
    build: SurveyMailBuilder,
  ): Promise<void> {
    if (project.customer) {
      await this.sendQuietly(
        project.customer,
        build(project.customer, this.mailBase(project, project.customer)),
      );
    }
  }

  // ---------- Private ----------

  private surveyNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'SITE_SURVEY_NOT_FOUND',
      'Không tìm thấy lịch khảo sát',
      { siteSurveyId: id },
    );
  }

  /** @throws ForbiddenError `NOT_PROJECT_CUSTOMER` */
  private assertProjectCustomer(project: Project, actor: AuthUser): void {
    if (actor.role !== 'CUSTOMER' || project.customerId !== actor.id) {
      throw new ForbiddenError(
        'NOT_PROJECT_CUSTOMER',
        'Chỉ khách hàng của dự án mới thực hiện được thao tác này',
        { projectId: project.id },
      );
    }
  }

  /** Khung khách đề xuất theo chỉ số (đang `REQUESTED` / `SCHEDULED`), còn ở tương lai. */
  private pickProposedSlot(survey: SiteSurvey, index: number): ProposedSlot {
    const slot = survey.proposedSlots[index];
    if (!slot) {
      throw new RequestValidationError([
        {
          field: 'slotIndex',
          errors: [
            `slotIndex phải từ 0 đến ${survey.proposedSlots.length - 1}`,
          ],
        },
      ]);
    }
    if (new Date(slot.startAt) <= this.clock.now()) {
      throw new RequestValidationError([
        {
          field: 'slotIndex',
          errors: ['Khung giờ này đã qua, hãy dời sang giờ khác'],
        },
      ]);
    }
    return slot;
  }

  /**
   * Khung giờ ở tương lai, `endAt` sau `startAt`; trả ISO 8601 (UTC), xếp theo giờ bắt đầu.
   * `field` = tên field báo lỗi (`''` khi khung gửi thẳng ở gốc body: lỗi ghi `startAt` / `endAt`).
   */
  private normalizeSlots(
    slots: readonly ProposedSlot[],
    field = 'proposedSlots',
  ): ProposedSlot[] {
    const now = this.clock.now();
    const errors: string[] = [];
    const prefix = (i: number) => (field ? `${field}[${i}].` : '');
    const parsed = slots.map((slot, i) => {
      const start = new Date(slot.startAt);
      const end = new Date(slot.endAt);
      if (start <= now) {
        errors.push(`${prefix(i)}startAt phải ở tương lai`);
      }
      if (end <= start) {
        errors.push(`${prefix(i)}endAt phải sau startAt`);
      }
      return { start, end };
    });
    if (errors.length) {
      throw new RequestValidationError([
        { field: field || 'startAt', errors },
      ]);
    }
    return parsed
      .sort((a, b) => a.start.getTime() - b.start.getTime())
      .map(({ start, end }) => ({
        startAt: start.toISOString(),
        endAt: end.toISOString(),
      }));
  }

  private mailBase(project: Project, to: User) {
    return {
      fullName: to.fullName,
      projectCode: project.code,
      projectTitle: project.title,
    };
  }

  private async notifyRequested(
    project: Project,
    survey: SiteSurvey,
  ): Promise<void> {
    await this.notifyParties(project, project.customerId, (_, base) =>
      siteSurveyRequestedEmail({
        ...base,
        address: survey.address,
        slots: survey.proposedSlots,
        customerName: project.customer?.fullName ?? '',
      }),
    );
  }

  private async notifyReviewed(
    project: Project,
    confirmed: boolean,
    reason: string | null,
  ): Promise<void> {
    await this.notifyParties(project, project.customerId, (_, base) =>
      siteSurveyReviewedEmail({ ...base, confirmed, reason }),
    );
  }

  /** Email customer, Staff phụ trách, Lead của dự án, trừ `exceptUserId`. */
  private async notifyParties(
    project: Project,
    exceptUserId: string,
    build: SurveyMailBuilder,
  ): Promise<void> {
    const recipients = new Map<string, User>();
    for (const user of [
      project.customer,
      project.staff,
      project.designer?.user,
    ]) {
      if (user && user.id !== exceptUserId) recipients.set(user.id, user);
    }
    for (const user of recipients.values()) {
      await this.sendQuietly(user, build(user, this.mailBase(project, user)));
    }
  }

  /** Email thông báo: lỗi chỉ ghi log, không làm hỏng thao tác đã commit. */
  private async sendQuietly(to: User, mail: MailContent): Promise<void> {
    try {
      await this.mailer.send({ to: to.email, ...mail });
    } catch (error) {
      this.logger.error(
        `Không gửi được email "${mail.subject}" cho user ${to.id}`,
        error instanceof Error ? error.stack : String(error),
      );
    }
  }
}
