import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  approveVersion,
  as,
  categoryIds,
  createDesigner,
  createProduct,
  projectInProductSelection,
  projectInQuoting,
  projectWithRender,
  seedEmail,
  seedProductsFor,
  selectAllProducts,
  sendQuotation,
  st,
  stageVersions,
  userId,
  versionDetail,
} from '../../helpers/e2e/flows.js';

/**
 * Quy tắc nghiệp vụ mới: số di động VN, Member tải file DXF tổng, chuyển nháp khi giao lại phòng,
 * khách xem phương án sản phẩm trước khi trả đợt mặt bằng, sản phẩm ngừng bán khi duyệt, giới hạn yêu cầu sửa báo giá.
 */
describe('Business rules (FE-01, FE-03, FE-08, FE-09, FE-11, FE-14)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  /** Staff thêm một Designer mới vào dự án (Member). */
  async function addMember(projectId: string) {
    const member = await createDesigner(ctx);
    await ctx
      .http()
      .post(`/projects/${projectId}/members`)
      .set(await as(ctx, 'STAFF'))
      .send({ designerId: member.id })
      .expect(st(201));
    return member;
  }

  it('IT-FE01-19 - đăng ký với số không phải di động VN → 400; số +84 hợp lệ → 201', async () => {
    const body = { password: 'Strong@12345', fullName: 'Khách SĐT' };
    for (const phone of ['0123456789', '090123456', '+1 2025550123', '842912345678']) {
      await ctx
        .http()
        .post('/auth/register')
        .send({ ...body, email: `phone-bad-${phone.replace(/\D/g, '')}@e2e.test`, phone })
        .expect(st(400));
    }
    await ctx
      .http()
      .post('/auth/register')
      .send({ ...body, email: 'phone-ok@e2e.test', phone: '+84912345678' })
      .expect(st(201));
  });

  it('IT-FE03-13 - Lead lấy lại phòng đã giao cho Member → nháp của Member chuyển sang Lead (movedDrafts), không bị xoá', async () => {
    const { project, render, categoryCodes } = await projectWithRender(ctx);
    const lead = await as(ctx, 'DESIGNER');
    const leadId = await userId(ctx, seedEmail('DESIGNER'));
    const member = await addMember(project.id);
    const element = (await versionDetail(ctx, render.id)).elements.find(
      (e) => e.category && (e as { roomId?: string | null }).roomId,
    ) as unknown as { id: string; roomId: string; category: { code: string } };
    expect(categoryCodes).toContain(element.category.code);
    const roomId = element.roomId;
    await ctx
      .http()
      .put(`/projects/${project.id}/room-assignments`)
      .set(lead)
      .send({ assignments: [{ roomId, designerId: member.id }] })
      .expect(st(200));
    const other = await createProduct(ctx, (await categoryIds(ctx)).get(element.category.code) as string);
    await ctx
      .http()
      .put(`/design-versions/${render.id}/room-drafts/${roomId}`)
      .set({ Authorization: `Bearer ${member.token}` })
      .send({ selections: [{ elementId: element.id, productId: other.id }] })
      .expect(st(200));

    const res = await ctx
      .http()
      .put(`/projects/${project.id}/room-assignments`)
      .set(lead)
      .send({ assignments: [{ roomId, designerId: leadId }] })
      .expect(st(200));
    expect(res.body.movedDrafts).toEqual([
      expect.objectContaining({ roomId, fromDesignerId: member.id, toDesignerId: leadId, count: 1 }),
    ]);
    const rows = await ctx.db.query(
      `SELECT designer_id FROM room_edit_drafts WHERE design_version_id = $1 AND room_id = $2`,
      [render.id, roomId],
    );
    expect(rows).toEqual([{ designer_id: leadId }]);
  });

  it('IT-FE08-08 - Member tải file DXF tổng của mặt bằng → 403 DOWNLOAD_FORBIDDEN (reason USE_ROOM_FILE); Lead → 200', async () => {
    const { project, layout } = await projectInProductSelection(ctx);
    const member = await addMember(project.id);
    const res = await ctx
      .http()
      .get(`/design-versions/${layout.id}/file`)
      .set({ Authorization: `Bearer ${member.token}` })
      .expect(st(403));
    expect(res.body.code).toBe('DOWNLOAD_FORBIDDEN');
    expect(res.body.details.reason).toBe('USE_ROOM_FILE');
    await ctx.http().get(`/design-versions/${layout.id}/file`).set(await as(ctx, 'DESIGNER')).expect(st(200));
  });

  it('IT-FE09-08 - khách duyệt bản RENDER_3D có sản phẩm đã ngừng bán → 422 PRODUCTS_UNAVAILABLE', async () => {
    const { render, products } = await projectWithRender(ctx);
    await ctx
      .http()
      .patch(`/products/${products.SOFA}`)
      .set(await as(ctx, 'SUPPLIER'))
      .send({ status: 'INACTIVE' })
      .expect(st(200));
    const res = await ctx
      .http()
      .post(`/design-versions/${render.id}/approval`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(422));
    expect(res.body.code).toBe('PRODUCTS_UNAVAILABLE');
    expect(JSON.stringify(res.body.details)).toContain(products.SOFA);
  });

  it('IT-FE11-06 - khách xem phương án sản phẩm khi chưa trả đợt LAYOUT_2D → 422 PREVIOUS_MILESTONE_UNPAID', async () => {
    const base = await projectInProductSelection(ctx);
    await seedProductsFor(ctx, base.categoryCodes);
    const [render] = await stageVersions(ctx, base.project.id, 'RENDER_3D');
    const element = (await versionDetail(ctx, render.id)).elements.find((e) => e.category)!;
    const res = await ctx
      .http()
      .get(`/design-elements/${element.id}/product-options`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(422));
    expect(res.body.code).toBe('PREVIOUS_MILESTONE_UNPAID');
    // Designer vẫn xem được.
    await ctx
      .http()
      .get(`/design-elements/${element.id}/product-options`)
      .set(await as(ctx, 'DESIGNER'))
      .expect(st(200));
  });

  it('IT-FE14-06 - khách yêu cầu sửa báo giá quá max_revisions_per_stage → 422 QUOTATION_CHANGE_LIMIT_REACHED, vẫn chấp nhận được', async () => {
    const { project, quotation, render, products } = await projectInQuoting(ctx);
    await ctx.db.query(`UPDATE contracts SET max_revisions_per_stage = 1 WHERE project_id = $1`, [project.id]);
    const customer = await as(ctx, 'CUSTOMER');
    await sendQuotation(ctx, quotation.id);
    await ctx
      .http()
      .post(`/quotations/${quotation.id}/revision-requests`)
      .set(customer)
      .send({ reason: 'Đổi mẫu rẻ hơn' })
      .expect(st(201));

    const cheaperSofa = await createProduct(ctx, (await categoryIds(ctx)).get('SOFA') as string, { price: '900000' });
    const next = await selectAllProducts(ctx, render.id, { ...products, SOFA: cheaperSofa.id }, 'MINOR');
    await approveVersion(ctx, next.id);
    const list = await ctx.http().get(`/projects/${project.id}/quotations`).set(await as(ctx, 'STAFF')).expect(st(200));
    const items = (Array.isArray(list.body) ? list.body : list.body.items) as { id: string; revisionNo: number }[];
    const second = items.find((q) => q.revisionNo === 2)!;
    await sendQuotation(ctx, second.id);

    const res = await ctx
      .http()
      .post(`/quotations/${second.id}/revision-requests`)
      .set(customer)
      .send({ reason: 'Đổi tiếp' })
      .expect(st(422));
    expect(res.body.code).toBe('QUOTATION_CHANGE_LIMIT_REACHED');
    expect(res.body.details).toMatchObject({ limit: 1, used: 1 });
    await ctx.http().post(`/quotations/${second.id}/acceptance`).set(customer).expect(st(200));
  });
});
