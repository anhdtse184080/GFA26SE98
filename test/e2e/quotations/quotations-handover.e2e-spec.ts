import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  as,
  getContract,
  listOf,
  milestoneOf,
  payMilestone,
  PNG,
  projectInQuoting,
  projectWithAcceptedQuotation,
  sendQuotation,
  st,
  stageVersions,
  submitHandover,
} from '../../helpers/e2e/flows.js';

/** FE-14: báo giá (tự tạo khi duyệt phối cảnh, gửi, chấp nhận / yêu cầu đổi); FE-15: hồ sơ bàn giao. */
describe('Quotations & Handover API (FE-14, FE-15)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  // ---------------- FE-14 ----------------

  it('IT-FE14-01 - khách duyệt phối cảnh → báo giá DRAFT tự tạo, tổng = tiền sản phẩm + phí thiết kế; Customer chưa thấy DRAFT', async () => {
    const { project, quotation } = await projectInQuoting(ctx);
    const detail = await ctx.http().get(`/quotations/${quotation.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(detail.body.status).toBe('DRAFT');
    expect(Number(detail.body.totalAmount)).toBe(Number(detail.body.productsSubtotal) + Number(detail.body.designFee));
    expect(Number(detail.body.designFee)).toBe(30_000_000);
    expect(detail.body.items.length).toBeGreaterThan(0);
    const seen = await ctx.http().get(`/projects/${project.id}/quotations`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(listOf(seen.body)).toHaveLength(0);
  });

  it('IT-FE14-02 - Staff gửi báo giá → 200 SENT, hạn hiệu lực mặc định, Customer nhận email', async () => {
    const { quotation } = await projectInQuoting(ctx);
    const before = ctx.fakes.mailer.sentTo('customer@e2e.test').length;
    const sent = await sendQuotation(ctx, quotation.id);
    expect(sent.status).toBe('SENT');
    expect(sent.validUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(ctx.fakes.mailer.sentTo('customer@e2e.test').length).toBeGreaterThan(before);
  });

  it('IT-FE14-03 - đặt hạn hiệu lực ở quá khứ → 422 QUOTATION_VALID_UNTIL_PAST; báo giá đã hết hạn thì khách chấp nhận → 422 QUOTATION_EXPIRED', async () => {
    const { quotation } = await projectInQuoting(ctx);
    const bad = await ctx
      .http()
      .patch(`/quotations/${quotation.id}`)
      .set(await as(ctx, 'STAFF'))
      .send({ validUntil: '2020-01-01' })
      .expect(st(422));
    expect(bad.body.code).toBe('QUOTATION_VALID_UNTIL_PAST');
    await sendQuotation(ctx, quotation.id);
    await ctx.db.query(`UPDATE quotations SET valid_until = '2020-01-01' WHERE id = $1`, [quotation.id]);
    const expired = await ctx
      .http()
      .post(`/quotations/${quotation.id}/acceptance`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(422));
    expect(expired.body.code).toBe('QUOTATION_EXPIRED');
  });

  it('Gia hạn báo giá hết hạn: Customer → 403; Staff → 200 và Customer chấp nhận được', async () => {
    const { quotation } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    await ctx.db.query(`UPDATE quotations SET valid_until = '2020-01-01' WHERE id = $1`, [quotation.id]);
    const customer = await as(ctx, 'CUSTOMER');
    const body = { validUntil: new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10) };
    await ctx.http().post(`/quotations/${quotation.id}/extension`).set(customer).send(body).expect(st(403));
    const extended = await ctx.http().post(`/quotations/${quotation.id}/extension`).set(await as(ctx, 'STAFF')).send(body).expect(st(200));
    expect(extended.body).toMatchObject({ status: 'SENT', validUntil: body.validUntil });
    const accepted = await ctx.http().post(`/quotations/${quotation.id}/acceptance`).set(customer).expect(st(200));
    expect(accepted.body.status).toBe('ACCEPTED');
  });

  it('IT-FE14-10 - hạn hiệu lực là ngày không có thật (30/02, tháng 13, 31/04) → 400 VALIDATION_ERROR field validUntil; ngày thật → 200', async () => {
    const { quotation } = await projectInQuoting(ctx);
    const staff = await as(ctx, 'STAFF');
    const year = ctx.fakes.clock.now().getFullYear() + 1;
    const expectInvalidDate = (res: { body: { code: string; details: { fields: { field: string }[] } } }) => {
      expect(res.body.code).toBe('VALIDATION_ERROR');
      expect(res.body.details.fields.map((f) => f.field)).toContain('validUntil');
    };
    for (const validUntil of [`${year}-02-30`, `${year}-13-01`]) {
      expectInvalidDate(
        await ctx.http().patch(`/quotations/${quotation.id}`).set(staff).send({ validUntil }).expect(st(400)),
      );
    }
    await ctx.http().patch(`/quotations/${quotation.id}`).set(staff).send({ validUntil: `${year}-02-28` }).expect(st(200));
    await sendQuotation(ctx, quotation.id);
    expectInvalidDate(
      await ctx
        .http()
        .post(`/quotations/${quotation.id}/extension`)
        .set(staff)
        .send({ validUntil: `${year}-04-31` })
        .expect(st(400)),
    );
  });

  it('IT-FE14-04 - Customer chấp nhận báo giá SENT → 200 ACCEPTED; chấp nhận lại → 422 INVALID_QUOTATION_STATUS_TRANSITION', async () => {
    const { quotation } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    const customer = await as(ctx, 'CUSTOMER');
    const ok = await ctx.http().post(`/quotations/${quotation.id}/acceptance`).set(customer).expect(st(200));
    expect(ok.body.status).toBe('ACCEPTED');
    const again = await ctx.http().post(`/quotations/${quotation.id}/acceptance`).set(customer).expect(st(422));
    expect(again.body.code).toBe('INVALID_QUOTATION_STATUS_TRANSITION');
  });

  it('IT-FE14-05 - Customer yêu cầu đổi báo giá → CHANGES_REQUESTED, bản phối cảnh REVISION_REQUESTED, dự án về PRODUCT_SELECTION', async () => {
    const { project, quotation, render } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    const res = await ctx
      .http()
      .post(`/quotations/${quotation.id}/revision-requests`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ reason: 'Tổng vượt dự kiến, đổi sofa rẻ hơn' })
      .expect(st(201));
    expect(res.body.status).toBe('CHANGES_REQUESTED');
    const renders = await stageVersions(ctx, project.id, 'RENDER_3D');
    expect(renders.find((v) => v.id === render.id)?.status).toBe('REVISION_REQUESTED');
    const p = await ctx.http().get(`/projects/${project.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(p.body.status).toBe('PRODUCT_SELECTION');
  });

  type QuotationBody = { id: string; status: string; cancelReason: string | null; changeRequestsUsed?: number };

  /** Báo giá `id` trong danh sách (Staff) và chi tiết (Customer). */
  async function quotationViews(projectId: string, id: string) {
    const list = await ctx.http().get(`/projects/${projectId}/quotations`).set(await as(ctx, 'STAFF')).expect(st(200));
    const detail = await ctx.http().get(`/quotations/${id}`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    return {
      listed: listOf<QuotationBody>(list.body).find((q) => q.id === id)!,
      detail: detail.body as QuotationBody,
    };
  }

  it('IT-FE14-07 - khách mở lại mặt bằng khi đang QUOTING → báo giá cũ CHANGES_REQUESTED, cancelReason LAYOUT_REOPENED (list + detail), không tính vào changeRequestsUsed', async () => {
    const { project, quotation, layout } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    await ctx
      .http()
      .post(`/design-versions/${layout.id}/layout-reopening`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ reason: 'Đổi bố trí phòng ngủ' })
      .expect(st(200));

    const { listed, detail } = await quotationViews(project.id, quotation.id);
    expect(listed).toMatchObject({ status: 'CHANGES_REQUESTED', cancelReason: 'LAYOUT_REOPENED' });
    expect(detail).toMatchObject({ status: 'CHANGES_REQUESTED', cancelReason: 'LAYOUT_REOPENED', changeRequestsUsed: 0 });
  });

  it('IT-FE14-08 - khách yêu cầu đổi báo giá → cancelReason null, changeRequestsUsed 1; báo giá đang SENT → cancelReason null', async () => {
    const { project, quotation } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    const sent = await quotationViews(project.id, quotation.id);
    expect(sent.detail).toMatchObject({ status: 'SENT', cancelReason: null });

    await ctx
      .http()
      .post(`/quotations/${quotation.id}/revision-requests`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ reason: 'Đổi sofa rẻ hơn' })
      .expect(st(201));

    const { listed, detail } = await quotationViews(project.id, quotation.id);
    expect(listed).toMatchObject({ status: 'CHANGES_REQUESTED', cancelReason: null });
    expect(detail).toMatchObject({ status: 'CHANGES_REQUESTED', cancelReason: null, changeRequestsUsed: 1 });
  });

  // ---------------- FE-15 ----------------

  const uploadAsset = async (versionId: string, file: Buffer = PNG, name = 'render.png', type = 'image/png') =>
    ctx
      .http()
      .post(`/design-versions/${versionId}/handover-assets`)
      .set(await as(ctx, 'DESIGNER'))
      .field('assetType', 'RENDER_IMAGE')
      .attach('files', file, { filename: name, contentType: type });

  it('IT-FE15-01 - Lead tải hồ sơ bàn giao khi khách chưa trả đợt phối cảnh → 422 PREVIOUS_MILESTONE_UNPAID', async () => {
    const { quotation, render } = await projectInQuoting(ctx);
    await sendQuotation(ctx, quotation.id);
    await ctx.http().post(`/quotations/${quotation.id}/acceptance`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    const res = await uploadAsset(render.id);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('PREVIOUS_MILESTONE_UNPAID');
  });

  it('IT-FE15-02 - Lead tải ảnh render vào hồ sơ → 201, danh sách hồ sơ có ảnh; file sai định dạng → 422 INVALID_ASSET_FILE', async () => {
    const { render } = await projectWithAcceptedQuotation(ctx);
    const ok = await uploadAsset(render.id);
    expect(ok.status).toBe(201);
    const list = await ctx.http().get(`/design-versions/${render.id}/handover-assets`).set(await as(ctx, 'DESIGNER')).expect(st(200));
    expect(JSON.stringify(list.body)).toContain('RENDER_IMAGE');
    const bad = await uploadAsset(render.id, Buffer.from('không phải ảnh'), 'render.png', 'image/png');
    expect(bad.status).toBe(422);
    expect(bad.body.code).toBe('INVALID_ASSET_FILE');
  });

  it('IT-FE15-03 - nộp hồ sơ bàn giao chưa có ảnh render → 422 HANDOVER_INCOMPLETE', async () => {
    const { render } = await projectWithAcceptedQuotation(ctx);
    const res = await ctx
      .http()
      .post(`/design-versions/${render.id}/handover-submission`)
      .set(await as(ctx, 'DESIGNER'))
      .expect(st(422));
    expect(res.body.code).toBe('HANDOVER_INCOMPLETE');
  });

  it('IT-FE15-04 - Customer yêu cầu sửa hồ sơ → CHANGES_REQUESTED; Lead nộp lại → SUBMITTED', async () => {
    const { render } = await projectWithAcceptedQuotation(ctx);
    const submitted = await submitHandover(ctx, render.id);
    expect(submitted.status).toBe('SUBMITTED');
    const req = await ctx
      .http()
      .post(`/design-versions/${render.id}/handover-revision-requests`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ reason: 'Thiếu ảnh phòng ngủ' })
      .expect(st(201));
    expect(req.body.status).toBe('CHANGES_REQUESTED');
    const again = await submitHandover(ctx, render.id);
    expect(again.status).toBe('SUBMITTED');
  });

  it('IT-FE15-05 - Customer duyệt hồ sơ → đợt cuối INVOICED, tải DXF bị chặn PAYMENT_REQUIRED; trả đợt cuối → dự án COMPLETED, tải được DXF', async () => {
    const { project, render } = await projectWithAcceptedQuotation(ctx);
    await submitHandover(ctx, render.id);
    const customer = await as(ctx, 'CUSTOMER');
    await ctx.http().post(`/design-versions/${render.id}/handover-approval`).set(customer).expect(st(200));
    const final = milestoneOf(await getContract(ctx, project.id), 'FINAL_PACKAGE');
    expect(final.status).toBe('INVOICED');
    const blocked = await ctx.http().get(`/design-versions/${render.id}/file`).set(customer).expect(st(403));
    expect(blocked.body.details.reason).toBe('PAYMENT_REQUIRED');
    await payMilestone(ctx, final.id);
    const p = await ctx.http().get(`/projects/${project.id}`).set(customer).expect(st(200));
    expect(p.body.status).toBe('COMPLETED');
    await ctx.http().get(`/design-versions/${render.id}/file`).set(customer).expect(st(200));
  });
});
