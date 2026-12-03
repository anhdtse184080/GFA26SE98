import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ForbiddenError,
  RequestValidationError,
} from '../../../src/common/errors/index.js';
import { authOf, caught, makeUser } from '../../helpers/index.js';
import { createSurveysHarness, FUTURE_SLOTS } from './site-surveys-harness.js';

describe('UT_ScheduleSurvey', () => {
  it('UT_ScheduleSurvey UTCID01 - lượt REQUESTED, slotIndex = 0 → SCHEDULED theo khung 0', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey();
    const result = await h.service.schedule(survey.id, h.asLead, { slotIndex: 0 });

    // Code thật không có field `scheduledSlot.slotIndex`: ghi scheduledAt/scheduledEndAt = khung 0.
    expect(result.status).toBe('SCHEDULED');
    expect(result.scheduledAt).toEqual(new Date(FUTURE_SLOTS[0].startAt));
    expect(result.scheduledEndAt).toEqual(new Date(FUTURE_SLOTS[0].endAt));
    expect(result.scheduledById).toBe(h.lead.id);
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(1);
  });

  it('UT_ScheduleSurvey UTCID02 - lượt REQUESTED, startAt / endAt mới ở tương lai → SCHEDULED, không theo khung đề xuất', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey();
    const startAt = '2026-12-10T01:00:00.000Z';
    const endAt = '2026-12-10T03:00:00.000Z';
    const result = await h.service.schedule(survey.id, h.asLead, { startAt, endAt });

    expect(result.status).toBe('SCHEDULED');
    expect(result.scheduledAt).toEqual(new Date(startAt));
    expect(result.scheduledEndAt).toEqual(new Date(endAt));
    // Khung khách đề xuất giữ nguyên.
    expect(result.proposedSlots).toEqual(FUTURE_SLOTS.slice(0, 2));
  });

  it('UT_ScheduleSurvey UTCID03 - slotIndex = số khung (ngoài phạm vi) → RequestValidationError 400', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey(); // 2 khung
    const error = await caught(h.service.schedule(survey.id, h.asLead, { slotIndex: 2 }));
    expect(error).toBeInstanceOf(RequestValidationError);
    expect(survey.status).toBe('REQUESTED');
  });

  it('UT_ScheduleSurvey UTCID04 - người gọi không phải Lead → ForbiddenError NOT_PROJECT_DESIGNER', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey();
    const member = makeUser('DESIGNER');
    h.members.isMember.mockResolvedValue(true); // Member xem được dự án nhưng không phải Lead
    const error = await caught(
      h.service.schedule(survey.id, authOf(member), { slotIndex: 0 }),
    );
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('NOT_PROJECT_DESIGNER');
  });

  it('UT_ScheduleSurvey UTCID05 - lượt CANCELLED → BusinessRuleError INVALID_SITE_SURVEY_STATUS_TRANSITION', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'CANCELLED' });
    const error = await caught(h.service.schedule(survey.id, h.asLead, { slotIndex: 0 }));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_SITE_SURVEY_STATUS_TRANSITION');
  });
});
