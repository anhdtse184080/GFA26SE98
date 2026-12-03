import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  as,
  assignLead,
  bearer,
  bookSurvey,
  createDesigner,
  createProject,
  futureSlot,
  measureAndSubmit,
  measurementBody,
  nextUnitNo,
  st,
  SURVEY_LOCATION,
} from '../../helpers/e2e/flows.js';

/** FE-04: đặt lịch, khảo sát hiện trạng, xác nhận / từ chối kết quả. */
describe('Site surveys API (FE-04)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  /** Dự án có Lead + khảo sát REQUESTED ở căn hộ riêng. */
  async function requested() {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const unitNo = nextUnitNo();
    const survey = await bookSurvey(ctx, project.id, unitNo);
    return { project, survey, unitNo };
  }

  it('IT-FE04-01 - Customer đặt lịch khảo sát với 2 khung giờ → 201 REQUESTED, Lead nhận email', async () => {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const before = ctx.fakes.mailer.sentTo('designer@e2e.test').length;
    const survey = await bookSurvey(ctx, project.id, nextUnitNo());
    expect(survey.status).toBe('REQUESTED');
    const detail = await ctx.http().get(`/site-surveys/${survey.id}`).set(await as(ctx, 'DESIGNER')).expect(st(200));
    expect(detail.body.proposedSlots).toHaveLength(2);
    expect(ctx.fakes.mailer.sentTo('designer@e2e.test').length).toBeGreaterThan(before);
  });

  it('IT-FE04-02 - đặt lịch khi dự án chưa có Lead → 422 DESIGNER_NOT_ASSIGNED', async () => {
    const project = await createProject(ctx);
    const res = await ctx
      .http()
      .post(`/projects/${project.id}/site-surveys`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ ...SURVEY_LOCATION, unitNo: nextUnitNo(), proposedSlots: [futureSlot(ctx, 2)] })
      .expect(st(422));
    expect(res.body.code).toBe('DESIGNER_NOT_ASSIGNED');
  });

  it('IT-FE04-03 - đặt lịch lần hai cho cùng dự án → 409 SITE_SURVEY_EXISTS', async () => {
    const { project } = await requested();
    const res = await ctx
      .http()
      .post(`/projects/${project.id}/site-surveys`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ ...SURVEY_LOCATION, unitNo: nextUnitNo(), proposedSlots: [futureSlot(ctx, 4)] })
      .expect(st(409));
    expect(res.body.code).toBe('SITE_SURVEY_EXISTS');
  });

  it('IT-FE04-04 - khung giờ kết thúc trước khi bắt đầu / ở quá khứ → 400 VALIDATION_ERROR', async () => {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const slot = futureSlot(ctx, 2);
    const past = futureSlot(ctx, -3);
    for (const proposedSlots of [[{ startAt: slot.endAt, endAt: slot.startAt }], [past]]) {
      const res = await ctx
        .http()
        .post(`/projects/${project.id}/site-surveys`)
        .set(await as(ctx, 'CUSTOMER'))
        .send({ ...SURVEY_LOCATION, unitNo: nextUnitNo(), proposedSlots })
        .expect(st(400));
      expect(res.body.code).toBe('VALIDATION_ERROR');
    }
  });

  it('IT-FE04-05 - Lead chốt khung giờ đầu tiên → 200 SCHEDULED, Customer nhận email', async () => {
    const { survey } = await requested();
    const before = ctx.fakes.mailer.sentTo('customer@e2e.test').length;
    const res = await ctx
      .http()
      .put(`/site-surveys/${survey.id}/schedule`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ slotIndex: 0 })
      .expect(st(200));
    expect(res.body.status).toBe('SCHEDULED');
    expect(ctx.fakes.mailer.sentTo('customer@e2e.test').length).toBeGreaterThan(before);
  });

  it('IT-FE04-06 - Member (không phải Lead) chốt lịch → 403 NOT_PROJECT_DESIGNER; Designer ngoài dự án → 404', async () => {
    const { project, survey } = await requested();
    const member = await createDesigner(ctx);
    await ctx
      .http()
      .post(`/projects/${project.id}/members`)
      .set(await as(ctx, 'STAFF'))
      .send({ designerId: member.id })
      .expect(st(201));
    const res = await ctx
      .http()
      .put(`/site-surveys/${survey.id}/schedule`)
      .set(bearer(member.token))
      .send({ slotIndex: 0 })
      .expect(st(403));
    expect(res.body.code).toBe('NOT_PROJECT_DESIGNER');
    const outsider = await createDesigner(ctx);
    const hidden = await ctx
      .http()
      .put(`/site-surveys/${survey.id}/schedule`)
      .set(bearer(outsider.token))
      .send({ slotIndex: 0 })
      .expect(st(404));
    expect(hidden.body.code).toBe('SITE_SURVEY_NOT_FOUND');
  });

  it('IT-FE04-07 - nhập số đo có 2 tầng trùng level → 400 VALIDATION_ERROR', async () => {
    const { survey, unitNo } = await requested();
    const lead = await as(ctx, 'DESIGNER');
    await ctx.http().put(`/site-surveys/${survey.id}/schedule`).set(lead).send({ slotIndex: 0 }).expect(st(200));
    const floor = measurementBody().floors[0];
    const res = await ctx
      .http()
      .put(`/site-surveys/${survey.id}/measurement`)
      .set(lead)
      .send(measurementBody({ unitNo, floors: [floor, { ...floor, name: 'Tầng lửng' }] }))
      .expect(st(400));
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('IT-FE04-08 - nộp kết quả khi tầng chưa có ảnh hiện trạng → 422 SURVEY_INCOMPLETE', async () => {
    const { survey, unitNo } = await requested();
    const lead = await as(ctx, 'DESIGNER');
    await ctx.http().put(`/site-surveys/${survey.id}/schedule`).set(lead).send({ slotIndex: 0 }).expect(st(200));
    await ctx
      .http()
      .put(`/site-surveys/${survey.id}/measurement`)
      .set(lead)
      .send(measurementBody({ unitNo }))
      .expect(st(200));
    const res = await ctx.http().post(`/site-surveys/${survey.id}/submission`).set(lead).expect(st(422));
    expect(res.body.code).toBe('SURVEY_INCOMPLETE');
  });

  it('IT-FE04-09 - Customer xác nhận kết quả → 200 CONFIRMED, căn hộ được tạo và gắn vào dự án', async () => {
    const { project, survey, unitNo } = await requested();
    await measureAndSubmit(ctx, survey.id, unitNo);
    const res = await ctx
      .http()
      .post(`/site-surveys/${survey.id}/confirmation`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(200));
    expect(res.body.status).toBe('CONFIRMED');
    const [row] = await ctx.db.query(
      `SELECT p.apartment_id, a.unit_no FROM projects p JOIN apartments a ON a.id = p.apartment_id WHERE p.id = $1`,
      [project.id],
    );
    expect(row.unit_no).toBe(unitNo);
  });

  it('IT-FE04-10 - Customer từ chối kết quả có lý do → 200 REJECTED, lý do được lưu, chưa tạo căn hộ', async () => {
    const { project, survey, unitNo } = await requested();
    await measureAndSubmit(ctx, survey.id, unitNo);
    const res = await ctx
      .http()
      .post(`/site-surveys/${survey.id}/rejection`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ reason: 'Số đo phòng khách chưa đúng' })
      .expect(st(200));
    expect(res.body.status).toBe('REJECTED');
    expect(JSON.stringify(res.body)).toContain('Số đo phòng khách chưa đúng');
    const [row] = await ctx.db.query('SELECT apartment_id FROM projects WHERE id = $1', [project.id]);
    expect(row.apartment_id).toBeNull();
  });
});
