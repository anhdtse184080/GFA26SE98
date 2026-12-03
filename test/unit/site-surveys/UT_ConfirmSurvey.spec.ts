import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
} from '../../../src/common/errors/index.js';
import { SiteSurveyReasonDto } from '../../../src/modules/site-surveys/dto/site-surveys.dto.js';
import { caught, invalidFields, uuid, validateBody } from '../../helpers/index.js';
import { createSurveysHarness } from './site-surveys-harness.js';

function submitted() {
  const h = createSurveysHarness();
  const survey = h.addSurvey({ status: 'SUBMITTED', measuredTotalArea: '75.50' });
  h.addFloor(survey.id, {
    level: 1,
    rooms: [
      { name: 'Phòng khách', roomType: 'LIVING_ROOM', area: '25.00', purpose: null },
    ],
  });
  return { h, survey };
}

describe('UT_ConfirmSurvey', () => {
  it('UT_ConfirmSurvey UTCID01 - lượt SUBMITTED, customer của dự án xác nhận → CONFIRMED; tạo căn + tầng + phòng và gắn vào dự án trong một transaction', async () => {
    const { h, survey } = submitted();
    const apartmentId = uuid();
    let insideTx = false;
    h.apartments.upsertFromSurvey.mockImplementation(() => {
      insideTx = h.uow.active;
      return Promise.resolve(apartmentId);
    });

    const result = await h.service.confirm(survey.id, h.asCustomer);

    expect(result).toMatchObject({ status: 'CONFIRMED', apartmentId });
    expect(insideTx).toBe(true);
    expect(h.uow.runs).toBe(1);
    expect(h.apartments.upsertFromSurvey).toHaveBeenCalledWith(
      h.customer.id,
      expect.objectContaining({
        unitNo: '12.05',
        netArea: '75.50',
        floors: [
          expect.objectContaining({
            level: 1,
            rooms: [expect.objectContaining({ name: 'Phòng khách' })],
          }),
        ],
      }),
    );
    expect(h.project.apartmentId).toBe(apartmentId);
    expect(h.projectsRepo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: h.project.id, apartmentId }),
    );
  });

  it('UT_ConfirmSurvey UTCID02 - căn đang có dự án khác chưa kết thúc → ConflictError APARTMENT_HAS_ACTIVE_PROJECT; transaction hủy', async () => {
    const { h, survey } = submitted();
    h.apartments.upsertFromSurvey.mockRejectedValue(
      new ConflictError('APARTMENT_HAS_ACTIVE_PROJECT', 'busy'),
    );

    const error = await caught(h.service.confirm(survey.id, h.asCustomer));

    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('APARTMENT_HAS_ACTIVE_PROJECT');
    // Lỗi ném ra từ trong uow.run → transaction rollback; không có ghi nào sau đó.
    expect(h.uow.active).toBe(false);
    expect(survey.status).toBe('SUBMITTED');
    expect(h.project.apartmentId).toBeNull();
    expect(h.repo.save).not.toHaveBeenCalled();
    expect(h.mailer.sent).toHaveLength(0);
  });

  it('UT_ConfirmSurvey UTCID03 - từ chối kèm lý do → REJECTED; Lead sửa và nộp lại được', async () => {
    const { h, survey } = submitted();
    const result = await h.service.reject(survey.id, h.asCustomer, 'Sai diện tích phòng ngủ');
    expect(result).toMatchObject({
      status: 'REJECTED',
      rejectionReason: 'Sai diện tích phòng ngủ',
    });
    expect(h.mailer.sentTo(h.lead.email)).toHaveLength(1);

    // Lead nộp lại: REJECTED → SUBMITTED được phép (tầng đã có ảnh).
    [...h.floorStore.values()][0].photos = [
      { id: uuid(), key: 'k', fileName: 'a.jpg', mimeType: 'image/jpeg', sizeBytes: 1, uploadedAt: '' },
    ];
    const resubmitted = await h.measurements.submit(survey.id, h.asLead);
    expect(resubmitted.status).toBe('SUBMITTED');
    expect(resubmitted.rejectionReason).toBeNull();
  });

  it('UT_ConfirmSurvey UTCID04 - từ chối không có lý do → bị validation chặn (400)', async () => {
    const result = await validateBody(SiteSurveyReasonDto, { reason: '   ' });
    expect(result.ok).toBe(false);
    expect(invalidFields(result)).toContain('reason');
    expect((await validateBody(SiteSurveyReasonDto, {})).ok).toBe(false);
  });

  it('UT_ConfirmSurvey UTCID05 - lượt REQUESTED → BusinessRuleError INVALID_SITE_SURVEY_STATUS_TRANSITION', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'REQUESTED' });
    const error = await caught(h.service.confirm(survey.id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_SITE_SURVEY_STATUS_TRANSITION');
    expect(h.apartments.upsertFromSurvey).not.toHaveBeenCalled();
  });
});
