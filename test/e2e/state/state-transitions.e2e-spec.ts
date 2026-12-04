import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  approveVersion,
  as,
  assignLead,
  bookSurvey,
  categoryIds,
  createContract,
  createProduct,
  createProject,
  DXF_KNOWN,
  futureSlot,
  getContract,
  measureAndSubmit,
  measurementBody,
  milestoneOf,
  nextUnitNo,
  payMilestone,
  PDF,
  PNG,
  projectCompleted,
  projectInDesign,
  projectInQuoting,
  projectWithConcept,
  registerCustomer,
  selectAllProducts,
  sendQuotation,
  signContract,
  st,
  stageVersions,
  SURVEY_LOCATION,
  submitConcept,
  surveyedProject,
  uploadLayout,
  userId,
} from '../../helpers/e2e/flows.js';
import { SchedulerService } from '../../../src/modules/scheduler/scheduler.service.js';

/**
 * ST-STATE: chuyển trạng thái của 8 máy trạng thái (User, Project, SiteSurvey, Contract, PaymentMilestone,
 * DesignVersion, Comment, Quotation) qua API thật – chuyển hợp lệ và chuyển không hợp lệ bị chặn kèm mã lỗi.
 */
describe('State transitions (ST-STATE)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const status = async (path: string, role: Parameters<typeof as>[1] = 'STAFF') =>
    (await ctx.http().get(path).set(await as(ctx, role)).expect(st(200))).body.status as string;

  // ---------------- User ----------------

  it('ST-STATE-01 - User: ACTIVE → LOCKED (LOCK) → ACTIVE (UNLOCK)', async () => {
    const u = await registerCustomer(ctx, 'state-lock@e2e.test');
    const admin = await as(ctx, 'ADMIN');
    const locked = await ctx.http().patch(`/admin/users/${u.id}/status`).set(admin).send({ action: 'LOCK' }).expect(st(200));
    expect(locked.body.status).toBe('LOCKED');
    const active = await ctx.http().patch(`/admin/users/${u.id}/status`).set(admin).send({ action: 'UNLOCK' }).expect(st(200));
    expect(active.body.status).toBe('ACTIVE');
  });

  it('ST-STATE-02 - User: UNLOCK tài khoản đang ACTIVE → 422 INVALID_USER_STATUS_TRANSITION', async () => {
    const u = await registerCustomer(ctx, 'state-unlock@e2e.test');
    const res = await ctx
      .http()
      .patch(`/admin/users/${u.id}/status`)
      .set(await as(ctx, 'ADMIN'))
      .send({ action: 'UNLOCK' })
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_USER_STATUS_TRANSITION');
  });

  it('ST-STATE-03 - User: gửi lại lời mời cho tài khoản đã ACTIVE (không còn INVITED) → 422 INVITATION_NOT_PENDING', async () => {
    const res = await ctx
      .http()
      .post(`/admin/users/${await userId(ctx, 'staff@e2e.test')}/invitations`)
      .set(await as(ctx, 'ADMIN'))
      .expect(st(422));
    expect(res.body.code).toBe('INVITATION_NOT_PENDING');
  });

  // ---------------- Project ----------------

  it('ST-STATE-04 - Project: DRAFT → CONTRACT_PENDING → IN_DESIGN → PRODUCT_SELECTION → QUOTING → COMPLETED', async () => {
    const project = await surveyedProject(ctx);
    const path = `/projects/${project.id}`;
    expect(await status(path)).toBe('DRAFT');
    const contract = await createContract(ctx, project.id);
    expect(await status(path)).toBe('CONTRACT_PENDING');
    await signContract(ctx, contract.id);
    await payMilestone(ctx, milestoneOf(contract, 'DEPOSIT').id);
    expect(await status(path)).toBe('IN_DESIGN');
    const concept = await submitConcept(ctx, project.id);
    await approveVersion(ctx, concept.id);
    const up = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    await approveVersion(ctx, up.body.id);
    expect(await status(path)).toBe('PRODUCT_SELECTION');
    // Phần còn lại của chuỗi đi bằng helper (đã kiểm từng bước ở IT); ở đây chỉ chốt trạng thái cuối.
    const done = await projectCompleted(ctx);
    expect(await status(`/projects/${done.project.id}`)).toBe('COMPLETED');
  });

  it('ST-STATE-05 - Project: sửa thông tin dự án khi đã IN_DESIGN → 422 PROJECT_NOT_EDITABLE', async () => {
    const { project } = await projectInDesign(ctx);
    const res = await ctx
      .http()
      .patch(`/projects/${project.id}`)
      .set(await as(ctx, 'STAFF'))
      .send({ title: 'Đổi tên muộn' })
      .expect(st(422));
    expect(res.body.code).toBe('PROJECT_NOT_EDITABLE');
  });

  it('ST-STATE-06 - Project: đặt khảo sát mới khi dự án đã khảo sát xong / không còn DRAFT → 422', async () => {
    const { project } = await projectInDesign(ctx);
    const res = await ctx
      .http()
      .post(`/projects/${project.id}/site-surveys`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ ...SURVEY_LOCATION, unitNo: nextUnitNo(), proposedSlots: [futureSlot(ctx, 3)] })
      .expect(st(422));
    expect(['PROJECT_NOT_EDITABLE', 'PROJECT_ALREADY_SURVEYED']).toContain(res.body.code);
  });

  it('ST-STATE-07 - Project: COMPLETED không đổi đội thiết kế được → 422 INVALID_PROJECT_STATUS', async () => {
    const { project } = await projectCompleted(ctx);
    const res = await ctx
      .http()
      .put(`/projects/${project.id}/team`)
      .set(await as(ctx, 'STAFF'))
      .send({ leadId: await userId(ctx, 'designer@e2e.test'), memberIds: [] })
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_PROJECT_STATUS');
  });

  // ---------------- SiteSurvey ----------------

  async function requestedSurvey() {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const unitNo = nextUnitNo();
    const survey = await bookSurvey(ctx, project.id, unitNo);
    return { project, survey, unitNo };
  }

  it('ST-STATE-08 - SiteSurvey: REQUESTED → SCHEDULED → SUBMITTED → CONFIRMED', async () => {
    const { survey, unitNo } = await requestedSurvey();
    const path = `/site-surveys/${survey.id}`;
    expect(await status(path, 'DESIGNER')).toBe('REQUESTED');
    await measureAndSubmit(ctx, survey.id, unitNo);
    expect(await status(path, 'DESIGNER')).toBe('SUBMITTED');
    await ctx.http().post(`${path}/confirmation`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(await status(path, 'DESIGNER')).toBe('CONFIRMED');
  });

  it('ST-STATE-09 - SiteSurvey: khách xác nhận khi còn REQUESTED → 422 INVALID_SITE_SURVEY_STATUS_TRANSITION', async () => {
    const { survey } = await requestedSurvey();
    const res = await ctx
      .http()
      .post(`/site-surveys/${survey.id}/confirmation`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_SITE_SURVEY_STATUS_TRANSITION');
  });

  it('ST-STATE-10 - SiteSurvey: REQUESTED → CANCELLED; chốt lịch sau khi hủy → 422 INVALID_SITE_SURVEY_STATUS_TRANSITION', async () => {
    const { survey } = await requestedSurvey();
    const cancelled = await ctx
      .http()
      .post(`/site-surveys/${survey.id}/cancellation`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ reason: 'Đổi kế hoạch' })
      .expect(st(200));
    expect(cancelled.body.status).toBe('CANCELLED');
    const res = await ctx
      .http()
      .put(`/site-surveys/${survey.id}/schedule`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ slotIndex: 0 })
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_SITE_SURVEY_STATUS_TRANSITION');
  });

  it('ST-STATE-11 - SiteSurvey: nhập số đo khi chưa chốt lịch (REQUESTED) → 422 INVALID_SITE_SURVEY_STATUS_TRANSITION', async () => {
    const { survey, unitNo } = await requestedSurvey();
    const res = await ctx
      .http()
      .put(`/site-surveys/${survey.id}/measurement`)
      .set(await as(ctx, 'DESIGNER'))
      .send(measurementBody({ unitNo }))
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_SITE_SURVEY_STATUS_TRANSITION');
  });

  // ---------------- Contract ----------------

  it('ST-STATE-12 - Contract: DRAFT gửi ký (AWAITING) → Staff rút yêu cầu ký → về chưa gửi, sửa lại được', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    const staff = await as(ctx, 'STAFF');
    await ctx
      .http()
      .put(`/contracts/${contract.id}/file`)
      .set(staff)
      .attach('file', PDF, { filename: 'hd.pdf', contentType: 'application/pdf' })
      .expect(st(200));
    const sent = await ctx.http().post(`/contracts/${contract.id}/signing-request`).set(staff).expect(st(200));
    expect(sent.body.esignStatus).not.toBe('NOT_SENT');
    await ctx.http().delete(`/contracts/${contract.id}/signing-request`).set(staff).expect(st(204));
    const c = await ctx.http().get(`/contracts/${contract.id}`).set(staff).expect(st(200));
    expect(c.body.status).toBe('DRAFT');
    await ctx.http().patch(`/contracts/${contract.id}`).set(staff).send({ reviewWindowDays: 10 }).expect(st(200));
  });

  it('ST-STATE-13 - Contract: rút yêu cầu ký khi chưa gửi ký → 422', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    const res = await ctx
      .http()
      .delete(`/contracts/${contract.id}/signing-request`)
      .set(await as(ctx, 'STAFF'))
      .expect(st(422));
    expect(['INVALID_ESIGN_STATUS_TRANSITION', 'CONTRACT_NOT_DRAFT']).toContain(res.body.code);
  });

  it('ST-STATE-14 - Contract: DRAFT → ACTIVE (ký) → COMPLETED (trả đợt cuối)', async () => {
    const { project } = await projectCompleted(ctx);
    const c = await getContract(ctx, project.id);
    expect(c.status).toBe('COMPLETED');
    expect(c.milestones.every((m) => m.status === 'PAID')).toBe(true);
  });

  it('ST-STATE-15 - Contract: sửa hợp đồng đã ACTIVE → 422 CONTRACT_NOT_EDITABLE', async () => {
    const { contract } = await projectInDesign(ctx);
    const res = await ctx
      .http()
      .patch(`/contracts/${contract.id}`)
      .set(await as(ctx, 'STAFF'))
      .send({ note: 'Sửa sau khi ký' })
      .expect(st(422));
    expect(res.body.code).toBe('CONTRACT_NOT_EDITABLE');
  });

  // ---------------- PaymentMilestone ----------------

  it('ST-STATE-16 - Milestone: PENDING → INVOICED (ký hợp đồng) → PAID (webhook)', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    expect(milestoneOf(contract, 'DEPOSIT').status).toBe('PENDING');
    await signContract(ctx, contract.id);
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('INVOICED');
    await payMilestone(ctx, milestoneOf(contract, 'DEPOSIT').id);
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('PAID');
  });

  it('ST-STATE-17 - Milestone: tạo thanh toán cho đợt đã PAID → 422 MILESTONE_NOT_PAYABLE', async () => {
    const { contract } = await projectInDesign(ctx);
    const res = await ctx
      .http()
      .post(`/payment-milestones/${milestoneOf(contract, 'DEPOSIT').id}/payments`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(422));
    expect(res.body.code).toBe('MILESTONE_NOT_PAYABLE');
  });

  it('ST-STATE-18 - Milestone: job quá hạn không đổi đợt đã PAID (PAID giữ nguyên dù quá due date)', async () => {
    const { project, contract } = await projectInDesign(ctx);
    const deposit = milestoneOf(contract, 'DEPOSIT');
    await ctx.db.query(`UPDATE payment_milestones SET due_date = '2020-01-01' WHERE id = $1`, [deposit.id]);
    await ctx.app.get(SchedulerService).markOverdueMilestones();
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('PAID');
  });

  // ---------------- DesignVersion ----------------

  it('ST-STATE-19 - DesignVersion (concept): DRAFT → SUBMITTED → APPROVED', async () => {
    const { project } = await projectInDesign(ctx);
    const lead = await as(ctx, 'DESIGNER');
    const created = await ctx
      .http()
      .post(`/projects/${project.id}/concepts`)
      .set(lead)
      .field('title', 'Concept trạng thái')
      .attach('files', PNG, { filename: 'c.png', contentType: 'image/png' })
      .expect(st(201));
    expect(created.body.status).toBe('DRAFT');
    const submitted = await ctx.http().post(`/design-versions/${created.body.id}/submission`).set(lead).expect(st(200));
    expect(submitted.body.status).toBe('SUBMITTED');
    const approved = await approveVersion(ctx, created.body.id);
    expect(approved.status).toBe('APPROVED');
  });

  it('ST-STATE-20 - DesignVersion: nộp lại concept đã SUBMITTED → 422 INVALID_DESIGN_VERSION_STATUS_TRANSITION', async () => {
    const { project } = await projectInDesign(ctx);
    const concept = await submitConcept(ctx, project.id);
    const res = await ctx
      .http()
      .post(`/design-versions/${concept.id}/submission`)
      .set(await as(ctx, 'DESIGNER'))
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_DESIGN_VERSION_STATUS_TRANSITION');
  });

  it('ST-STATE-21 - DesignVersion: v1 SUPERSEDED khi có v2; khách duyệt lại v1 → v1 APPROVED, v2 SUPERSEDED', async () => {
    const { project } = await projectWithConcept(ctx);
    const v1 = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    const v2 = await uploadLayout(ctx, project.id, { title: 'v2', revisionType: 'MINOR' }, DXF_KNOWN);
    expect(v2.status).toBe(201);
    let stage = await stageVersions(ctx, project.id, 'LAYOUT_2D');
    expect(stage.map((v) => v.status)).toEqual(['SUPERSEDED', 'SUBMITTED']);
    await approveVersion(ctx, v1.body.id);
    stage = await stageVersions(ctx, project.id, 'LAYOUT_2D');
    expect(stage.map((v) => v.status)).toEqual(['APPROVED', 'SUPERSEDED']);
  });

  it('ST-STATE-22 - DesignVersion: yêu cầu sửa bản đã APPROVED → 422 STAGE_ALREADY_APPROVED', async () => {
    const { project } = await projectWithConcept(ctx);
    const v1 = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    await approveVersion(ctx, v1.body.id);
    const res = await ctx
      .http()
      .post(`/design-versions/${v1.body.id}/revision-requests`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ content: 'Đổi ý' })
      .expect(st(422));
    expect(res.body.code).toBe('STAGE_ALREADY_APPROVED');
  });

  // ---------------- Comment ----------------

  async function openComment() {
    const { project } = await projectWithConcept(ctx);
    const up = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    const c = await ctx
      .http()
      .post(`/design-versions/${up.body.id}/comments`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ content: 'Đèn thả thấp quá', floorId: up.body.floors[0].id, pinPosition: { x: 1, y: 1 } })
      .expect(st(201));
    return c.body as { id: string };
  }

  const act = async (id: string, role: 'CUSTOMER' | 'DESIGNER', body: object) =>
    ctx.http().patch(`/comments/${id}/status`).set(await as(ctx, role)).send(body);

  it('ST-STATE-23 - Comment: OPEN → ADDRESSED → OPEN (khách REOPEN kèm phản hồi)', async () => {
    const c = await openComment();
    expect((await act(c.id, 'DESIGNER', { action: 'ADDRESS' })).body.status).toBe('ADDRESSED');
    const reopened = await act(c.id, 'CUSTOMER', { action: 'REOPEN', reply: 'Vẫn thấp, nâng thêm 20cm' });
    expect(reopened.status).toBe(200);
    expect(reopened.body.status).toBe('OPEN');
  });

  it('ST-STATE-24 - Comment: REOPEN không kèm phản hồi → 422 REPLY_REQUIRED', async () => {
    const c = await openComment();
    await act(c.id, 'DESIGNER', { action: 'ADDRESS' });
    const res = await act(c.id, 'CUSTOMER', { action: 'REOPEN' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('REPLY_REQUIRED');
  });

  it('ST-STATE-25 - Comment: Designer ADDRESS comment đã RESOLVED → 422 INVALID_COMMENT_STATUS_TRANSITION', async () => {
    const c = await openComment();
    await act(c.id, 'DESIGNER', { action: 'ADDRESS' });
    expect((await act(c.id, 'CUSTOMER', { action: 'ACCEPT' })).body.status).toBe('RESOLVED');
    const res = await act(c.id, 'DESIGNER', { action: 'ADDRESS' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INVALID_COMMENT_STATUS_TRANSITION');
  });

  // ---------------- Quotation ----------------

  it('ST-STATE-26 - Quotation: DRAFT → SENT → ACCEPTED', async () => {
    const { quotation } = await projectInQuoting(ctx);
    expect(quotation.status).toBe('DRAFT');
    expect((await sendQuotation(ctx, quotation.id)).status).toBe('SENT');
    const ok = await ctx.http().post(`/quotations/${quotation.id}/acceptance`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(ok.body.status).toBe('ACCEPTED');
  });

  it('ST-STATE-27 - Quotation: gửi lại báo giá đã ACCEPTED → 422 INVALID_QUOTATION_STATUS_TRANSITION', async () => {
    const { quotation } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    await ctx.http().post(`/quotations/${quotation.id}/acceptance`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    const res = await ctx
      .http()
      .post(`/quotations/${quotation.id}/sending`)
      .set(await as(ctx, 'STAFF'))
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_QUOTATION_STATUS_TRANSITION');
  });

  it('ST-STATE-28 - Quotation: SENT → CHANGES_REQUESTED; chấp nhận sau đó → 422 INVALID_QUOTATION_STATUS_TRANSITION', async () => {
    const { quotation } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    const customer = await as(ctx, 'CUSTOMER');
    const changed = await ctx
      .http()
      .post(`/quotations/${quotation.id}/revision-requests`)
      .set(customer)
      .send({ reason: 'Giảm ngân sách' })
      .expect(st(201));
    expect(changed.body.status).toBe('CHANGES_REQUESTED');
    const res = await ctx.http().post(`/quotations/${quotation.id}/acceptance`).set(customer).expect(st(422));
    expect(res.body.code).toBe('INVALID_QUOTATION_STATUS_TRANSITION');
  });

  it('ST-STATE-29 - Quotation: sửa hạn hiệu lực của báo giá đã ACCEPTED → 422 INVALID_QUOTATION_STATUS_TRANSITION', async () => {
    const { quotation } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    await ctx.http().post(`/quotations/${quotation.id}/acceptance`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    const res = await ctx
      .http()
      .patch(`/quotations/${quotation.id}`)
      .set(await as(ctx, 'STAFF'))
      .send({ validUntil: '2099-12-31' })
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_QUOTATION_STATUS_TRANSITION');
  });

  it('ST-STATE-30 - Quotation: sau CHANGES_REQUESTED, Lead lưu bản mới và khách duyệt → báo giá revision 2 DRAFT', async () => {
    const { project, quotation, render, products } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    await ctx
      .http()
      .post(`/quotations/${quotation.id}/revision-requests`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ reason: 'Đổi mẫu rẻ hơn' })
      .expect(st(201));
    // Đổi sang một mẫu sofa khác (lưu y nguyên bản cũ bị chặn 422 NO_CHANGES).
    const cheaperSofa = await createProduct(ctx, (await categoryIds(ctx)).get('SOFA') as string, { price: '900000' });
    const next = await selectAllProducts(ctx, render.id, { ...products, SOFA: cheaperSofa.id }, 'MINOR');
    await approveVersion(ctx, next.id);
    const list = await ctx.http().get(`/projects/${project.id}/quotations`).set(await as(ctx, 'STAFF')).expect(st(200));
    const items = (Array.isArray(list.body) ? list.body : list.body.items) as { revisionNo: number; status: string }[];
    expect(items.find((q) => q.revisionNo === 2)?.status).toBe('DRAFT');
    expect(items.find((q) => q.revisionNo === 1)?.status).toBe('CHANGES_REQUESTED');
  });
});
