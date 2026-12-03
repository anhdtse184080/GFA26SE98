import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  approveVersion,
  as,
  assignLead,
  bearer,
  bookSurvey,
  categoryIds,
  createContract,
  createProduct,
  createProject,
  DXF_KNOWN,
  futureSlot,
  getContract,
  listOf,
  measureAndSubmit,
  measurementBody,
  milestoneOf,
  nextUnitNo,
  payMilestone,
  projectInQuoting,
  projectWithAcceptedQuotation,
  projectWithConcept,
  selectAllProducts,
  sendQuotation,
  signContract,
  st,
  stageVersions,
  submitHandover,
  SURVEY_LOCATION,
  surveyedProject,
  uploadLayout,
} from '../../helpers/e2e/flows.js';

/** ST-WF: 5 quy trình nghiệp vụ đầu-cuối, mỗi quy trình 1 luồng chính + 1 luồng ngoại lệ, qua API thật. */
describe('Business workflows (ST-WF)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const projectStatus = async (id: string) =>
    (await ctx.http().get(`/projects/${id}`).set(await as(ctx, 'STAFF')).expect(st(200))).body.status as string;

  // ---------------- WF01: Tiếp nhận khách hàng & khởi tạo dự án ----------------

  it('ST-WF01-01 - [Chính] khách đăng ký + xác thực email → Staff tạo dự án → giao Lead → khách đặt lịch khảo sát', async () => {
    const email = 'wf01@e2e.test';
    const password = 'Strong@12345';
    await ctx.http().post('/auth/register').send({ email, password, fullName: 'Khách WF01' }).expect(st(201));
    await ctx
      .http()
      .post('/auth/verify-email')
      .send({ email, otp: ctx.fakes.mailer.lastOtpFor(email) })
      .expect(st(200));
    const token = await ctx.loginAs(email, password);
    const project = await createProject(ctx, { customerEmail: email });
    await assignLead(ctx, project.id);
    const mine = await ctx.http().get('/projects').set(bearer(token)).expect(st(200));
    expect(JSON.stringify(mine.body)).toContain(project.id);
    const survey = await ctx
      .http()
      .post(`/projects/${project.id}/site-surveys`)
      .set(bearer(token))
      .send({ ...SURVEY_LOCATION, unitNo: nextUnitNo(), proposedSlots: [futureSlot(ctx, 2)] })
      .expect(st(201));
    expect(survey.body.status).toBe('REQUESTED');
  });

  it('ST-WF01-02 - [Ngoại lệ] khách chưa xác thực email không đăng nhập được (403); dự án chưa có Lead thì không đặt được lịch (422)', async () => {
    const email = 'wf01-x@e2e.test';
    await ctx.http().post('/auth/register').send({ email, password: 'Strong@12345', fullName: 'Khách WF01 X' }).expect(st(201));
    const login = await ctx.http().post('/auth/login').send({ email, password: 'Strong@12345' }).expect(st(403));
    expect(login.body.code).toBe('EMAIL_NOT_VERIFIED');
    const project = await createProject(ctx);
    const res = await ctx
      .http()
      .post(`/projects/${project.id}/site-surveys`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ ...SURVEY_LOCATION, unitNo: nextUnitNo(), proposedSlots: [futureSlot(ctx, 2)] })
      .expect(st(422));
    expect(res.body.code).toBe('DESIGNER_NOT_ASSIGNED');
  });

  // ---------------- WF02: Khảo sát → hợp đồng → đặt cọc ----------------

  it('ST-WF02-01 - [Chính] khảo sát CONFIRMED → lập hợp đồng → ký OTP → trả cọc → dự án IN_DESIGN', async () => {
    const project = await surveyedProject(ctx);
    expect(await projectStatus(project.id)).toBe('DRAFT');
    const contract = await createContract(ctx, project.id);
    expect(await projectStatus(project.id)).toBe('CONTRACT_PENDING');
    const signed = await signContract(ctx, contract.id);
    expect(signed.status).toBe('ACTIVE');
    await payMilestone(ctx, milestoneOf(contract, 'DEPOSIT').id);
    expect(await projectStatus(project.id)).toBe('IN_DESIGN');
  });

  it('ST-WF02-02 - [Ngoại lệ] khách từ chối kết quả khảo sát → chưa lập được hợp đồng; Lead sửa số đo, nộp lại → khách xác nhận → lập hợp đồng được', async () => {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const unitNo = nextUnitNo();
    const survey = await bookSurvey(ctx, project.id, unitNo);
    await measureAndSubmit(ctx, survey.id, unitNo);
    const customer = await as(ctx, 'CUSTOMER');
    await ctx.http().post(`/site-surveys/${survey.id}/rejection`).set(customer).send({ reason: 'Sai diện tích' }).expect(st(200));
    const blocked = await ctx
      .http()
      .post(`/projects/${project.id}/contract`)
      .set(await as(ctx, 'STAFF'))
      .send({ totalDesignFee: '1000000', maxRevisionsPerStage: 2, reviewWindowDays: 7, milestones: [{ seqNo: 1, name: 'Cọc', stageType: 'DEPOSIT', amount: '1000000', dueTrigger: 'ON_CONTRACT_ACTIVE' }] })
      .expect(st(422));
    expect(blocked.body.code).toBe('SITE_SURVEY_NOT_CONFIRMED');
    const lead = await as(ctx, 'DESIGNER');
    await ctx
      .http()
      .put(`/site-surveys/${survey.id}/measurement`)
      .set(lead)
      .send(measurementBody({ unitNo, floors: [{ ...measurementBody().floors[0], measuredArea: 75 }] }))
      .expect(st(200));
    await ctx.http().post(`/site-surveys/${survey.id}/submission`).set(lead).expect(st(200));
    await ctx.http().post(`/site-surveys/${survey.id}/confirmation`).set(customer).expect(st(200));
    await createContract(ctx, project.id);
    expect(await projectStatus(project.id)).toBe('CONTRACT_PENDING');
  });

  // ---------------- WF03: Thiết kế concept → mặt bằng → chọn sản phẩm ----------------

  it('ST-WF03-01 - [Chính] concept duyệt → mặt bằng duyệt → trả đợt mặt bằng → Lead chọn sản phẩm → khách duyệt → QUOTING', async () => {
    const { project } = await projectInQuoting(ctx);
    expect(await projectStatus(project.id)).toBe('QUOTING');
    const concepts = await ctx.http().get(`/projects/${project.id}/concepts`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(listOf<{ status: string }>(concepts.body).map((c) => c.status)).toContain('APPROVED');
    const stages = await Promise.all(
      (['LAYOUT_2D', 'RENDER_3D'] as const).map((t) => stageVersions(ctx, project.id, t)),
    );
    expect(stages.map((s) => s.at(-1)?.status)).toEqual(['APPROVED', 'APPROVED']);
  });

  it('ST-WF03-02 - [Ngoại lệ] khách yêu cầu sửa mặt bằng → Lead upload v2 (MAJOR) → khách duyệt v2 → PRODUCT_SELECTION', async () => {
    const { project } = await projectWithConcept(ctx);
    const v1 = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    await ctx
      .http()
      .post(`/design-versions/${v1.body.id}/revision-requests`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ content: 'Đổi vị trí giường' })
      .expect(st(201));
    expect(await projectStatus(project.id)).toBe('IN_DESIGN');
    const v2 = await uploadLayout(ctx, project.id, { title: 'v2', revisionType: 'MAJOR' }, DXF_KNOWN);
    expect(v2.status).toBe(201);
    await approveVersion(ctx, v2.body.id);
    expect(await projectStatus(project.id)).toBe('PRODUCT_SELECTION');
    const stage = await stageVersions(ctx, project.id, 'LAYOUT_2D');
    expect(stage.map((v) => v.status)).toEqual(['SUPERSEDED', 'APPROVED']);
  });

  // ---------------- WF04: Báo giá → bàn giao → hoàn tất ----------------

  it('ST-WF04-01 - [Chính] gửi báo giá → khách chấp nhận → trả đợt phối cảnh → nộp + duyệt hồ sơ → trả đợt cuối → COMPLETED', async () => {
    const { project, render } = await projectWithAcceptedQuotation(ctx);
    await submitHandover(ctx, render.id);
    await ctx.http().post(`/design-versions/${render.id}/handover-approval`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    await payMilestone(ctx, milestoneOf(await getContract(ctx, project.id), 'FINAL_PACKAGE').id);
    expect(await projectStatus(project.id)).toBe('COMPLETED');
    expect((await getContract(ctx, project.id)).status).toBe('COMPLETED');
  });

  it('ST-WF04-02 - [Ngoại lệ] khách yêu cầu đổi báo giá → Lead đổi mẫu → khách duyệt lại → báo giá mới được chấp nhận', async () => {
    const { project, quotation, render, products } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    const customer = await as(ctx, 'CUSTOMER');
    await ctx
      .http()
      .post(`/quotations/${quotation.id}/revision-requests`)
      .set(customer)
      .send({ reason: 'Vượt ngân sách' })
      .expect(st(201));
    expect(await projectStatus(project.id)).toBe('PRODUCT_SELECTION');
    const cheap = await createProduct(ctx, (await categoryIds(ctx)).get('SOFA') as string, { price: '800000' });
    const next = await selectAllProducts(ctx, render.id, { ...products, SOFA: cheap.id }, 'MINOR');
    await approveVersion(ctx, next.id);
    const list = await ctx.http().get(`/projects/${project.id}/quotations`).set(await as(ctx, 'STAFF')).expect(st(200));
    const items = (Array.isArray(list.body) ? list.body : list.body.items) as { id: string; revisionNo: number; totalAmount: string }[];
    const second = items.find((q) => q.revisionNo === 2)!;
    expect(Number(second.totalAmount)).toBeLessThan(Number(items.find((q) => q.revisionNo === 1)!.totalAmount));
    await sendQuotation(ctx, second.id);
    const ok = await ctx.http().post(`/quotations/${second.id}/acceptance`).set(customer).expect(st(200));
    expect(ok.body.status).toBe('ACCEPTED');
  });

  // ---------------- WF05: Thanh toán theo đợt ----------------

  it('ST-WF05-01 - [Chính] đợt cọc INVOICED → khách tạo link → PayOS báo đã trả → giao dịch SUCCESS, đợt PAID, Staff nhận email', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    await signContract(ctx, contract.id);
    const before = ctx.fakes.mailer.sentTo('staff@e2e.test').length;
    const tx = await payMilestone(ctx, milestoneOf(contract, 'DEPOSIT').id);
    const detail = await ctx.http().get(`/payment-transactions/${tx.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(detail.body.status).toBe('SUCCESS');
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('PAID');
    expect(ctx.fakes.mailer.sentTo('staff@e2e.test').length).toBeGreaterThan(before);
  });

  it('ST-WF05-02 - [Ngoại lệ] webhook báo sai số tiền → giao dịch FAILED, đợt vẫn INVOICED; khách tạo link mới và trả đúng → PAID', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    await signContract(ctx, contract.id);
    const deposit = milestoneOf(contract, 'DEPOSIT');
    const link = await ctx
      .http()
      .post(`/payment-milestones/${deposit.id}/payments`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(201));
    const orderCode = Number(link.body.transaction.gatewayTxnRef);
    await ctx
      .http()
      .post('/payments/webhooks/payos')
      .send(ctx.fakes.payments.buildWebhook({ orderCode, amount: 1_000 }))
      .expect(st(200));
    const failed = await ctx
      .http()
      .get(`/payment-transactions/${link.body.transaction.id}`)
      .set(await as(ctx, 'STAFF'))
      .expect(st(200));
    expect(failed.body.status).toBe('FAILED');
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('INVOICED');
    await payMilestone(ctx, deposit.id);
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('PAID');
  });
});
