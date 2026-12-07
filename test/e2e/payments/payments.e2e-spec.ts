import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SchedulerService } from '../../../src/modules/scheduler/scheduler.service.js';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  as,
  bearer,
  createContract,
  DXF_KNOWN,
  getContract,
  listOf,
  milestoneOf,
  payMilestone,
  projectWithConcept,
  registerCustomer,
  signContract,
  st,
  surveyedProject,
  uploadLayout,
} from '../../helpers/e2e/flows.js';

/** FE-06: thanh toán theo đợt qua PayOS (giả), webhook, job quá hạn / tự duyệt. */
describe('Payments & Scheduler API (FE-06)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  /** Hợp đồng đã ký: đợt cọc INVOICED. */
  async function signed() {
    const project = await surveyedProject(ctx);
    const contract = await createContract(ctx, project.id);
    await signContract(ctx, contract.id);
    return { project, contract, deposit: milestoneOf(contract, 'DEPOSIT') };
  }

  const createLink = async (milestoneId: string, status: number) =>
    ctx
      .http()
      .post(`/payment-milestones/${milestoneId}/payments`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(status));

  it('IT-FE06-01 - Customer tạo link thanh toán đợt cọc → 201, có checkoutUrl / QR, số tiền đúng đợt', async () => {
    const { deposit } = await signed();
    const res = await createLink(deposit.id, 201);
    expect(res.body.checkoutUrl).toMatch(/^https:\/\//);
    expect(res.body.qrCode).toEqual(expect.any(String));
    expect(Number(res.body.transaction.amount)).toBe(9_000_000);
    expect(res.body.transaction.status).toBe('PENDING');
  });

  it('IT-FE06-02 - tạo link cho đợt chưa phát hành (PENDING) → 422 MILESTONE_NOT_PAYABLE', async () => {
    const { contract } = await signed();
    const res = await createLink(milestoneOf(contract, 'LAYOUT_2D').id, 422);
    expect(res.body.code).toBe('MILESTONE_NOT_PAYABLE');
  });

  it('IT-FE06-03 - webhook hợp lệ → 200; giao dịch SUCCESS, đợt PAID, dự án IN_DESIGN', async () => {
    const { project, deposit } = await signed();
    const tx = await payMilestone(ctx, deposit.id);
    const detail = await ctx.http().get(`/payment-transactions/${tx.id}`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(detail.body.status).toBe('SUCCESS');
    const c = await getContract(ctx, project.id);
    expect(milestoneOf(c, 'DEPOSIT').status).toBe('PAID');
    const p = await ctx.http().get(`/projects/${project.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(p.body.status).toBe('IN_DESIGN');
  });

  it('IT-FE06-04 - webhook sai chữ ký → 400 INVALID_WEBHOOK_SIGNATURE, đợt vẫn INVOICED', async () => {
    const { project, deposit } = await signed();
    const link = await createLink(deposit.id, 201);
    const orderCode = Number(link.body.transaction.gatewayTxnRef);
    const res = await ctx
      .http()
      .post('/payments/webhooks/payos')
      .send(ctx.fakes.payments.buildWebhook({ orderCode, amount: 9_000_000 }, false))
      .expect(st(400));
    expect(res.body.code).toBe('INVALID_WEBHOOK_SIGNATURE');
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('INVOICED');
  });

  it('IT-FE06-05 - webhook tới cổng không hỗ trợ → 404 PAYMENT_GATEWAY_NOT_FOUND', async () => {
    const res = await ctx.http().post('/payments/webhooks/momo').send({ data: {}, signature: 'x' }).expect(st(404));
    expect(res.body.code).toBe('PAYMENT_GATEWAY_NOT_FOUND');
  });

  it('IT-FE06-06 - PayOS gửi lại cùng webhook 2 lần → đều 200, chỉ ghi nhận 1 lần thanh toán', async () => {
    const { project, deposit } = await signed();
    const link = await createLink(deposit.id, 201);
    const orderCode = Number(link.body.transaction.gatewayTxnRef);
    ctx.fakes.payments.markPaid(orderCode);
    const hook = ctx.fakes.payments.buildWebhook({ orderCode, amount: 9_000_000 });
    await ctx.http().post('/payments/webhooks/payos').send(hook).expect(st(200));
    const first = milestoneOf(await getContract(ctx, project.id), 'DEPOSIT') as { paidAt?: string };
    await ctx.http().post('/payments/webhooks/payos').send(hook).expect(st(200));
    const second = milestoneOf(await getContract(ctx, project.id), 'DEPOSIT') as { status: string; paidAt?: string };
    expect(second.status).toBe('PAID');
    expect(second.paidAt).toBe(first.paidAt);
    const [row] = await ctx.db.query(
      `SELECT count(*)::int AS n FROM payment_transactions WHERE milestone_id = $1 AND status = 'SUCCESS'`,
      [deposit.id],
    );
    expect(row.n).toBe(1);
  });

  it('IT-FE06-07 - cổng thanh toán chưa cấu hình → 503 PAYMENT_GATEWAY_NOT_CONFIGURED', async () => {
    const { deposit } = await signed();
    ctx.fakes.payments.configured = false;
    try {
      const res = await createLink(deposit.id, 503);
      expect(res.body.code).toBe('PAYMENT_GATEWAY_NOT_CONFIGURED');
    } finally {
      ctx.fakes.payments.configured = true;
    }
  });

  it('IT-FE06-08 - lịch sử giao dịch: Customer chỉ thấy giao dịch của mình; Staff xem theo hợp đồng', async () => {
    const { contract, deposit } = await signed();
    const tx = await payMilestone(ctx, deposit.id);
    const mine = await ctx.http().get('/payment-transactions').set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(listOf<{ id: string }>(mine.body).map((t) => t.id)).toContain(tx.id);
    const other = await registerCustomer(ctx, 'payer-other@e2e.test');
    const theirs = await ctx.http().get('/payment-transactions').set(bearer(other.token)).expect(st(200));
    expect(listOf<{ id: string }>(theirs.body).map((t) => t.id)).not.toContain(tx.id);
    const byContract = await ctx
      .http()
      .get(`/contracts/${contract.id}/payment-transactions`)
      .set(await as(ctx, 'STAFF'))
      .expect(st(200));
    expect(listOf<{ id: string }>(byContract.body).map((t) => t.id)).toContain(tx.id);
  });

  it('IT-FE06-09 - job quá hạn: đợt INVOICED quá hạn thanh toán → OVERDUE, Customer nhận email nhắc', async () => {
    const { project, deposit } = await signed();
    await ctx.db.query(`UPDATE payment_milestones SET due_date = '2020-01-01' WHERE id = $1`, [deposit.id]);
    const before = ctx.fakes.mailer.sentTo('customer@e2e.test').length;
    await ctx.app.get(SchedulerService).markOverdueMilestones();
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('OVERDUE');
    expect(ctx.fakes.mailer.sentTo('customer@e2e.test').length).toBeGreaterThan(before);
    // Đợt quá hạn vẫn thanh toán được.
    await payMilestone(ctx, deposit.id);
    expect(milestoneOf(await getContract(ctx, project.id), 'DEPOSIT').status).toBe('PAID');
  });

  it('IT-FE06-10 - job tự duyệt: mặt bằng hết hạn duyệt → APPROVED (autoApproved), dự án PRODUCT_SELECTION', async () => {
    const { project } = await projectWithConcept(ctx);
    const up = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    expect(up.status).toBe(201);
    const c = await getContract(ctx, project.id);
    await ctx.db.query(
      `UPDATE payment_milestones SET review_deadline = now() - interval '1 hour' WHERE id = $1`,
      [milestoneOf(c, 'LAYOUT_2D').id],
    );
    await ctx.app.get(SchedulerService).autoApproveStages();
    const v = await ctx.http().get(`/design-versions/${up.body.id}`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(v.body.status).toBe('APPROVED');
    const after = milestoneOf(await getContract(ctx, project.id), 'LAYOUT_2D') as unknown as { status: string; autoApproved: boolean };
    expect(after).toMatchObject({ status: 'INVOICED', autoApproved: true });
    const p = await ctx.http().get(`/projects/${project.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(p.body.status).toBe('PRODUCT_SELECTION');
  });
});
