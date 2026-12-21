import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  ageSigningOtps,
  as,
  assignLead,
  contractBody,
  createContract,
  createProject,
  PDF,
  signContract,
  st,
  surveyedProject,
} from '../../helpers/e2e/flows.js';

/** FE-05: lập hợp đồng, đợt thanh toán, ký điện tử bằng OTP. */
describe('Contracts API (FE-05)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const post = async (projectId: string, body: unknown, status: number) =>
    ctx
      .http()
      .post(`/projects/${projectId}/contract`)
      .set(await as(ctx, 'STAFF'))
      .send(body as object)
      .expect(st(status));

  const customerName = async () =>
    (await ctx.http().get('/users/me').set(await as(ctx, 'CUSTOMER')).expect(st(200))).body.fullName as string;

  /** Hợp đồng DRAFT đã có file PDF và đã gửi ký (chờ khách ký). */
  async function awaitingSignature() {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    const staff = await as(ctx, 'STAFF');
    await ctx
      .http()
      .put(`/contracts/${contract.id}/file`)
      .set(staff)
      .attach('file', PDF, { filename: 'hop-dong.pdf', contentType: 'application/pdf' })
      .expect(st(200));
    await ctx.http().post(`/contracts/${contract.id}/signing-request`).set(staff).expect(st(200));
    return { project, contract };
  }

  it('IT-FE05-01 - Staff lập hợp đồng cho dự án đã khảo sát → 201 DRAFT, 4 đợt PENDING, dự án CONTRACT_PENDING', async () => {
    const project = await surveyedProject(ctx);
    const res = await post(project.id, contractBody(), 201);
    expect(res.body).toMatchObject({ status: 'DRAFT', totalDesignFee: '30000000.00' });
    expect(res.body.milestones.map((m: { status: string }) => m.status)).toEqual(['PENDING', 'PENDING', 'PENDING', 'PENDING']);
    const p = await ctx.http().get(`/projects/${project.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(p.body.status).toBe('CONTRACT_PENDING');
  });

  it('IT-FE05-02 - lập hợp đồng khi khảo sát chưa được khách xác nhận → 422 SITE_SURVEY_NOT_CONFIRMED', async () => {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const res = await post(project.id, contractBody(), 422);
    expect(res.body.code).toBe('SITE_SURVEY_NOT_CONFIRMED');
  });

  it('IT-FE05-03 - lập hợp đồng lần hai cho cùng dự án → 409 CONTRACT_ALREADY_EXISTS', async () => {
    const project = await surveyedProject(ctx);
    await createContract(ctx, project.id);
    const res = await post(project.id, contractBody(), 409);
    expect(res.body.code).toBe('CONTRACT_ALREADY_EXISTS');
  });

  it('IT-FE05-04 - tổng các đợt khác phí thiết kế → 422 MILESTONE_TOTAL_MISMATCH', async () => {
    const project = await surveyedProject(ctx);
    const res = await post(project.id, contractBody({ totalDesignFee: '31000000' }), 422);
    expect(res.body.code).toBe('MILESTONE_TOTAL_MISMATCH');
  });

  it('IT-FE05-05 - đợt 1 không phải DEPOSIT / trùng giai đoạn → 422 INVALID_MILESTONES', async () => {
    const project = await surveyedProject(ctx);
    const base = contractBody();
    const swapped = base.milestones.map((m, i) =>
      i === 0 ? { ...m, stageType: 'LAYOUT_2D', dueTrigger: 'ON_STAGE_APPROVED' } : m,
    );
    const res = await post(project.id, { ...base, milestones: swapped }, 422);
    expect(res.body.code).toBe('INVALID_MILESTONES');
  });

  it('IT-FE05-06 - tải file hợp đồng không phải PDF → 422 INVALID_PDF_FILE', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    const res = await ctx
      .http()
      .put(`/contracts/${contract.id}/file`)
      .set(await as(ctx, 'STAFF'))
      .attach('file', Buffer.from('không phải pdf'), { filename: 'hop-dong.pdf', contentType: 'application/pdf' })
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_PDF_FILE');
  });

  it('IT-FE05-07 - gửi ký khi chưa tải file hợp đồng → 422 CONTRACT_FILE_MISSING', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    const res = await ctx
      .http()
      .post(`/contracts/${contract.id}/signing-request`)
      .set(await as(ctx, 'STAFF'))
      .expect(st(422));
    expect(res.body.code).toBe('CONTRACT_FILE_MISSING');
  });

  it('IT-FE05-08 - sửa hợp đồng DRAFT → 200; sau khi gửi ký sửa tiếp → 422 CONTRACT_NOT_EDITABLE', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    const staff = await as(ctx, 'STAFF');
    const edited = await ctx
      .http()
      .patch(`/contracts/${contract.id}`)
      .set(staff)
      .send({ reviewWindowDays: 5, note: 'Đã thương lượng lại' })
      .expect(st(200));
    expect(edited.body.reviewWindowDays).toBe(5);
    await ctx
      .http()
      .put(`/contracts/${contract.id}/file`)
      .set(staff)
      .attach('file', PDF, { filename: 'hop-dong.pdf', contentType: 'application/pdf' })
      .expect(st(200));
    await ctx.http().post(`/contracts/${contract.id}/signing-request`).set(staff).expect(st(200));
    const res = await ctx.http().patch(`/contracts/${contract.id}`).set(staff).send({ reviewWindowDays: 9 }).expect(st(422));
    expect(res.body.code).toBe('CONTRACT_NOT_EDITABLE');
  });

  it('IT-FE05-09 - hợp đồng DRAFT chưa gửi ký bị ẩn với Customer: xin OTP ký → 404 CONTRACT_NOT_FOUND', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    const res = await ctx
      .http()
      .post(`/contracts/${contract.id}/signature-otps`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(404));
    expect(res.body.code).toBe('CONTRACT_NOT_FOUND');
  });

  it('IT-FE05-10 - ký với OTP sai → 422 OTP_INVALID, hợp đồng vẫn DRAFT', async () => {
    const { project, contract } = await awaitingSignature();
    const customer = await as(ctx, 'CUSTOMER');
    await ageSigningOtps(ctx);
    await ctx.http().post(`/contracts/${contract.id}/signature-otps`).set(customer).expect(st(200));
    const otp = ctx.fakes.mailer.lastOtpFor('customer@e2e.test');
    const res = await ctx
      .http()
      .post(`/contracts/${contract.id}/signatures`)
      .set(customer)
      .send({ otp: otp === '000000' ? '111111' : '000000', signerName: await customerName(), agreed: true })
      .expect(st(422));
    expect(res.body.code).toBe('OTP_INVALID');
    const c = await ctx.http().get(`/projects/${project.id}/contract`).set(customer).expect(st(200));
    expect(c.body.status).toBe('DRAFT');
  });

  it('IT-FE05-11 - ký với OTP đúng → 201 ACTIVE, SIGNED, đợt cọc INVOICED, chữ ký lưu đúng hash file', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    await signContract(ctx, contract.id);
    const c = await ctx.http().get(`/projects/${project.id}/contract`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(c.body).toMatchObject({ status: 'ACTIVE', esignStatus: 'SIGNED' });
    expect(c.body.milestones[0]).toMatchObject({ stageType: 'DEPOSIT', status: 'INVOICED' });
    expect(c.body.signature.documentHash).toBe(c.body.unsignedFile.hash);
    expect(c.body.signedFile.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('IT-FE05-13 - ký khi chưa xác nhận đồng ý → 400; gõ sai họ tên → 422 SIGNER_NAME_MISMATCH', async () => {
    const { contract } = await awaitingSignature();
    const customer = await as(ctx, 'CUSTOMER');
    const sign = (body: object) => ctx.http().post(`/contracts/${contract.id}/signatures`).set(customer).send(body);
    await sign({ otp: '123456', signerName: await customerName() }).expect(st(400));
    await sign({ otp: '123456', signerName: await customerName(), agreed: false }).expect(st(400));
    const res = await sign({ otp: '123456', signerName: 'Người Khác', agreed: true }).expect(st(422));
    expect(res.body.code).toBe('SIGNER_NAME_MISMATCH');
  });

  it('IT-FE05-14 - sau khi ký, Staff thay file / sửa điều khoản / rút yêu cầu ký → 422', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    await signContract(ctx, contract.id);
    const staff = await as(ctx, 'STAFF');
    const upload = await ctx
      .http()
      .put(`/contracts/${contract.id}/file`)
      .set(staff)
      .attach('file', PDF, { filename: 'hop-dong.pdf', contentType: 'application/pdf' })
      .expect(st(422));
    expect(upload.body.code).toBe('CONTRACT_NOT_EDITABLE');
    const edit = await ctx.http().patch(`/contracts/${contract.id}`).set(staff).send({ reviewWindowDays: 9 }).expect(st(422));
    expect(edit.body.code).toBe('CONTRACT_NOT_EDITABLE');
    await ctx.http().delete(`/contracts/${contract.id}/signing-request`).set(staff).expect(st(422));
  });

  it('IT-FE05-12 - ký lại hợp đồng đã ký → bị chặn (409 CONTRACT_ALREADY_SIGNED / 422 CONTRACT_NOT_AWAITING_SIGNATURE)', async () => {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    await signContract(ctx, contract.id);
    const res = await ctx
      .http()
      .post(`/contracts/${contract.id}/signatures`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ otp: '123456', signerName: await customerName(), agreed: true });
    expect([409, 422]).toContain(res.status);
    expect(['CONTRACT_ALREADY_SIGNED', 'CONTRACT_NOT_AWAITING_SIGNATURE']).toContain(res.body.code);
  });
});
