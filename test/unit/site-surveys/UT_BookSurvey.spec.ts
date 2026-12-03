import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
  RequestValidationError,
} from '../../../src/common/errors/index.js';
import { CreateSiteSurveyDto } from '../../../src/modules/site-surveys/dto/site-surveys.dto.js';
import type { BookSurveyInput } from '../../../src/modules/site-surveys/site-surveys.service.js';
import { caught, invalidFields, uuid, validateBody } from '../../helpers/index.js';
import {
  createSurveysHarness,
  FUTURE_SLOTS,
  LOCATION,
} from './site-surveys-harness.js';

const booking = (slots = FUTURE_SLOTS.slice(0, 2)): BookSurveyInput => ({
  ...LOCATION,
  proposedSlots: slots,
  note: null,
});

describe('UT_BookSurvey', () => {
  it('UT_BookSurvey UTCID01 - dự án DRAFT chưa có căn, đã có Lead, 2 khung giờ tương lai → lưu REQUESTED; email Lead sau commit', async () => {
    const h = createSurveysHarness();
    const survey = await h.service.book(h.project.id, h.asCustomer, booking());

    expect(survey.status).toBe('REQUESTED');
    expect(survey.proposedSlots).toEqual(FUTURE_SLOTS.slice(0, 2));
    expect(h.repo.createIfNoActive).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: h.project.id,
        requestedById: h.customer.id,
      }),
    );
    // Email gửi sau khi INSERT xong (không trong transaction): Lead + Staff, không gửi cho người đặt.
    expect(h.mailer.sentTo(h.lead.email)).toHaveLength(1);
    expect(h.mailer.sentTo(h.staff.email)).toHaveLength(1);
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(0);
  });

  it('UT_BookSurvey UTCID02 - 1 khung giờ (tối thiểu) → lưu REQUESTED', async () => {
    const h = createSurveysHarness();
    const body = { ...LOCATION, proposedSlots: FUTURE_SLOTS.slice(0, 1) };
    expect((await validateBody(CreateSiteSurveyDto, body)).ok).toBe(true);
    const survey = await h.service.book(
      h.project.id,
      h.asCustomer,
      booking(FUTURE_SLOTS.slice(0, 1)),
    );
    expect(survey.status).toBe('REQUESTED');
    expect(survey.proposedSlots).toHaveLength(1);
  });

  it('UT_BookSurvey UTCID03 - 4 khung giờ (vượt tối đa 3) → bị validation chặn (400)', async () => {
    const result = await validateBody(CreateSiteSurveyDto, {
      ...LOCATION,
      proposedSlots: FUTURE_SLOTS,
    });
    expect(result.ok).toBe(false);
    expect(invalidFields(result)).toContain('proposedSlots');
  });

  it('UT_BookSurvey UTCID04 - khung giờ ở quá khứ → bị từ chối (RequestValidationError 400)', async () => {
    const h = createSurveysHarness();
    const error = await caught(
      h.service.book(
        h.project.id,
        h.asCustomer,
        booking([
          { startAt: '2026-11-30T02:00:00.000Z', endAt: '2026-11-30T04:00:00.000Z' },
        ]),
      ),
    );
    expect(error).toBeInstanceOf(RequestValidationError);
    expect(h.repo.createIfNoActive).not.toHaveBeenCalled();
  });

  it('UT_BookSurvey UTCID05 - chưa giao Lead → BusinessRuleError DESIGNER_NOT_ASSIGNED', async () => {
    const h = createSurveysHarness({ withLead: false });
    const error = await caught(h.service.book(h.project.id, h.asCustomer, booking()));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('DESIGNER_NOT_ASSIGNED');
  });

  it('UT_BookSurvey UTCID06 - đã có lượt khảo sát đang hiệu lực → ConflictError SITE_SURVEY_EXISTS', async () => {
    const h = createSurveysHarness();
    h.addSurvey({ status: 'SCHEDULED' });
    const error = await caught(h.service.book(h.project.id, h.asCustomer, booking()));
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('SITE_SURVEY_EXISTS');
    expect(h.mailer.sent).toHaveLength(0);
  });

  it('UT_BookSurvey UTCID07 - dự án đã có căn → BusinessRuleError PROJECT_ALREADY_SURVEYED', async () => {
    const h = createSurveysHarness({ apartmentId: uuid() });
    const error = await caught(h.service.book(h.project.id, h.asCustomer, booking()));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('PROJECT_ALREADY_SURVEYED');
  });

  it('UT_BookSurvey UTCID08 - hủy lượt SCHEDULED kèm lý do → CANCELLED', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'SCHEDULED' });
    const result = await h.service.cancel(survey.id, h.asCustomer, 'Bận việc đột xuất');
    expect(result).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'Bận việc đột xuất',
      cancelledById: h.customer.id,
      cancelledAt: h.clock.now(),
    });
  });

  it('UT_BookSurvey UTCID09 - hủy lượt SUBMITTED → BusinessRuleError INVALID_SITE_SURVEY_STATUS_TRANSITION', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'SUBMITTED' });
    const error = await caught(h.service.cancel(survey.id, h.asCustomer, 'Đổi ý'));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_SITE_SURVEY_STATUS_TRANSITION');
    expect(survey.status).toBe('SUBMITTED');
  });
});
