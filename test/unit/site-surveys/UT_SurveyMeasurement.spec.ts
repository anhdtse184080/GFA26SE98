import { describe, expect, it } from 'vitest';
import { BusinessRuleError } from '../../../src/common/errors/index.js';
import {
  MAX_PHOTOS_PER_FLOOR,
  type SurveyPhoto,
} from '../../../src/modules/site-surveys/entities/site-survey-floor.entity.js';
import type { MeasurementInput } from '../../../src/modules/site-surveys/site-survey-measurements.service.js';
import { caught, jpegFile, textFile, uuid } from '../../helpers/index.js';
import { createSurveysHarness, LOCATION } from './site-surveys-harness.js';

const photo = (): SurveyPhoto => ({
  id: uuid(),
  key: `site-surveys/x/${uuid()}.jpg`,
  fileName: 'a.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 10,
  uploadedAt: '2026-12-01T00:00:00.000Z',
});

const measurement = (): MeasurementInput => ({
  ...LOCATION,
  layoutCode: '2PN-A',
  note: 'Tường phòng khách có vết nứt nhỏ',
  floors: [
    {
      level: 1,
      name: 'Tầng 1',
      floorHeightMm: null,
      measuredArea: '75.50',
      note: null,
      rooms: [
        { name: 'Phòng khách', roomType: 'LIVING_ROOM', area: '25.00', purpose: null },
      ],
    },
    {
      level: 2,
      name: 'Gác lửng',
      floorHeightMm: 2600,
      measuredArea: '20.00',
      note: null,
      rooms: [],
    },
  ],
});

describe('UT_SurveyMeasurement', () => {
  it('UT_SurveyMeasurement UTCID01 - lượt SCHEDULED, tầng và phòng hợp lệ → thay toàn bộ kết quả đo', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'SCHEDULED' });
    const kept = h.addFloor(survey.id, { level: 1, photos: [photo()] });
    const dropped = h.addFloor(survey.id, { level: 3, name: 'Tầng 3', photos: [photo()] });
    await h.storage.save(dropped.photos[0].key, Buffer.from('x'), 'image/jpeg');

    const result = await h.measurements.recordMeasurement(survey.id, h.asLead, measurement());

    expect(result).toMatchObject({ layoutCode: '2PN-A', leadNote: 'Tường phòng khách có vết nứt nhỏ' });
    const floors = [...h.floorStore.values()].sort((a, b) => a.level - b.level);
    expect(floors.map((f) => f.level)).toEqual([1, 2]);
    // Tầng giữ level giữ ảnh; tầng mới mặc định cao 3000 mm khi null; tầng bị bỏ xóa kèm file ảnh.
    expect(floors[0].id).toBe(kept.id);
    expect(floors[0].photos).toHaveLength(1);
    expect(floors[0].floorHeightMm).toBe(3000);
    expect(floors[1].floorHeightMm).toBe(2600);
    expect(h.repo.deleteFloors).toHaveBeenCalledWith([dropped.id]);
    expect(h.storage.has(dropped.photos[0].key)).toBe(false);
  });

  it('UT_SurveyMeasurement UTCID02 - upload ảnh JPG trong giới hạn → lưu file và gắn vào tầng', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'SCHEDULED' });
    const floor = h.addFloor(survey.id);

    const photos = await h.measurements.addPhotos(floor.id, h.asLead, [jpegFile(2048)]);

    expect(photos).toHaveLength(1);
    expect(photos[0]).toMatchObject({ mimeType: 'image/jpeg', sizeBytes: 2048, fileName: 'photo.jpg' });
    expect(photos[0].key).toMatch(new RegExp(`^site-surveys/${survey.id}/${floor.id}/.+\\.jpg$`));
    expect(h.storage.has(photos[0].key)).toBe(true);
    expect(h.floorStore.get(floor.id)!.photos).toEqual(photos);
  });

  it('UT_SurveyMeasurement UTCID03 - upload file không phải ảnh → BusinessRuleError INVALID_SURVEY_PHOTO', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'SCHEDULED' });
    const floor = h.addFloor(survey.id);
    const error = await caught(h.measurements.addPhotos(floor.id, h.asLead, [textFile('a.jpg')]));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_SURVEY_PHOTO');
    expect(h.storage.keys()).toHaveLength(0);
  });

  it('UT_SurveyMeasurement UTCID04 - tầng đã đủ số ảnh tối đa → BusinessRuleError SURVEY_PHOTO_LIMIT_REACHED', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'SCHEDULED' });
    const floor = h.addFloor(survey.id, {
      photos: Array.from({ length: MAX_PHOTOS_PER_FLOOR }, photo),
    });
    const error = await caught(h.measurements.addPhotos(floor.id, h.asLead, [jpegFile()]));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('SURVEY_PHOTO_LIMIT_REACHED');
    expect(h.storage.keys()).toHaveLength(0);
  });

  it('UT_SurveyMeasurement UTCID05 - mọi tầng có số đo và ảnh; nộp → SUBMITTED, báo customer', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'SCHEDULED' });
    h.addFloor(survey.id, { level: 1, measuredArea: '75.50', photos: [photo()] });
    h.addFloor(survey.id, { level: 2, measuredArea: '20.25', photos: [photo()] });

    const result = await h.measurements.submit(survey.id, h.asLead);

    expect(result.status).toBe('SUBMITTED');
    expect(result.measuredTotalArea).toBe('95.75');
    expect(result.submittedAt).toEqual(h.clock.now());
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(1);
  });

  it('UT_SurveyMeasurement UTCID06 - nộp khi một tầng chưa có ảnh → BusinessRuleError SURVEY_INCOMPLETE', async () => {
    const h = createSurveysHarness();
    const survey = h.addSurvey({ status: 'SCHEDULED' });
    h.addFloor(survey.id, { level: 1, photos: [photo()] });
    h.addFloor(survey.id, { level: 2, photos: [] });

    const error = await caught(h.measurements.submit(survey.id, h.asLead));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('SURVEY_INCOMPLETE');
    expect(error.details).toMatchObject({ missingPhotoLevels: [2] });
    expect(survey.status).toBe('SCHEDULED');
    expect(h.mailer.sent).toHaveLength(0);
  });
});
