import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  as,
  assignLead,
  bearer,
  createDesigner,
  createProject,
  listOf,
  registerCustomer,
  st,
  surveyedProject,
  userId,
} from '../../helpers/e2e/flows.js';

/** FE-03: dự án, đội thiết kế, giao phòng, căn hộ. */
describe('Projects, Team & Apartments API (FE-03)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('IT-FE03-01 - Staff tạo dự án → 201 DRAFT có mã dự án; Customer thấy dự án trong danh sách của mình', async () => {
    const created = await ctx
      .http()
      .post('/projects')
      .set(await as(ctx, 'STAFF'))
      .send({
        customerEmail: 'customer@e2e.test',
        title: 'Căn hộ 3PN Thảo Điền',
        budgetMin: '150000000',
        budgetMax: '250000000',
        householdSize: 4,
      })
      .expect(st(201));
    expect(created.body).toMatchObject({ status: 'DRAFT', code: expect.any(String) });
    const mine = await ctx.http().get('/projects').set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(listOf<{ id: string }>(mine.body).map((p) => p.id)).toContain(created.body.id);
  });

  it('IT-FE03-02 - ngân sách min > max → 422 INVALID_BUDGET_RANGE', async () => {
    const res = await ctx
      .http()
      .post('/projects')
      .set(await as(ctx, 'STAFF'))
      .send({ customerEmail: 'customer@e2e.test', title: 'Sai ngân sách', budgetMin: '300000000', budgetMax: '100000000' })
      .expect(st(422));
    expect(res.body.code).toBe('INVALID_BUDGET_RANGE');
  });

  it('IT-FE03-03 - email khách hàng không tồn tại → 404 USER_NOT_FOUND', async () => {
    const res = await ctx
      .http()
      .post('/projects')
      .set(await as(ctx, 'STAFF'))
      .send({ customerEmail: 'nobody@e2e.test', title: 'Không có khách', budgetMin: '1000000', budgetMax: '2000000' })
      .expect(st(404));
    expect(res.body.code).toBe('USER_NOT_FOUND');
  });

  it('IT-FE03-04 - Customer / Designer tạo dự án → 403 (chỉ Staff)', async () => {
    for (const role of ['CUSTOMER', 'DESIGNER'] as const) {
      await ctx
        .http()
        .post('/projects')
        .set(await as(ctx, role))
        .send({ customerEmail: 'customer@e2e.test', title: 'X', budgetMin: '1000000', budgetMax: '2000000' })
        .expect(st(403));
    }
  });

  it('IT-FE03-05 - Staff giao Lead → 200; Designer thấy dự án trong danh sách được giao', async () => {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const detail = await ctx.http().get(`/projects/${project.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(detail.body.designer?.id ?? detail.body.designerId).toBe(await userId(ctx, 'designer@e2e.test'));
    const list = await ctx.http().get('/projects').set(await as(ctx, 'DESIGNER')).expect(st(200));
    expect(listOf<{ id: string }>(list.body).map((p) => p.id)).toContain(project.id);
  });

  it('IT-FE03-06 - Customer xem dự án của khách khác → 404 PROJECT_NOT_FOUND (không lộ tồn tại)', async () => {
    const other = await registerCustomer(ctx, 'other-customer@e2e.test');
    const project = await createProject(ctx, { customerEmail: other.email });
    const res = await ctx.http().get(`/projects/${project.id}`).set(await as(ctx, 'CUSTOMER')).expect(st(404));
    expect(res.body.code).toBe('PROJECT_NOT_FOUND');
    await ctx.http().get(`/projects/${project.id}`).set(bearer(other.token)).expect(st(200));
  });

  it('IT-FE03-07 - giao Lead cho Designer đang tắt nhận việc → 422 DESIGNER_NOT_AVAILABLE', async () => {
    const busy = await createDesigner(ctx);
    await ctx
      .http()
      .patch(`/admin/designers/${busy.id}/availability`)
      .set(await as(ctx, 'ADMIN'))
      .send({ isAvailable: false })
      .expect(st(200));
    const project = await createProject(ctx);
    const res = await ctx
      .http()
      .put(`/projects/${project.id}/designer`)
      .set(await as(ctx, 'STAFF'))
      .send({ designerId: busy.id })
      .expect(st(422));
    expect(res.body.code).toBe('DESIGNER_NOT_AVAILABLE');
  });

  it('IT-FE03-08 - Staff thêm Member → 201; thêm lại → 409 PROJECT_MEMBER_EXISTS; Lead tự thêm → 403 TEAM_MANAGED_BY_STAFF', async () => {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const member = await createDesigner(ctx);
    const lead = await as(ctx, 'STAFF');
    const byLead = await ctx
      .http()
      .post(`/projects/${project.id}/members`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ designerId: member.id })
      .expect(st(403));
    expect(byLead.body.code).toBe('TEAM_MANAGED_BY_STAFF');
    await ctx.http().post(`/projects/${project.id}/members`).set(lead).send({ designerId: member.id }).expect(st(201));
    const members = await ctx.http().get(`/projects/${project.id}/members`).set(lead).expect(st(200));
    expect(JSON.stringify(members.body)).toContain(member.id);
    const dup = await ctx
      .http()
      .post(`/projects/${project.id}/members`)
      .set(lead)
      .send({ designerId: member.id })
      .expect(st(409));
    expect(dup.body.code).toBe('PROJECT_MEMBER_EXISTS');
  });

  it('IT-FE03-09 - Staff gỡ Member → 204, Member không còn trong đội', async () => {
    const project = await createProject(ctx);
    await assignLead(ctx, project.id);
    const member = await createDesigner(ctx);
    const lead = await as(ctx, 'STAFF');
    await ctx.http().post(`/projects/${project.id}/members`).set(lead).send({ designerId: member.id }).expect(st(201));
    await ctx.http().delete(`/projects/${project.id}/members/${member.id}`).set(lead).expect(st(204));
    const members = await ctx.http().get(`/projects/${project.id}/members`).set(lead).expect(st(200));
    expect(JSON.stringify(members.body)).not.toContain(member.id);
  });

  it('IT-FE03-10 - Lead giao phòng cho Member → 200, danh sách giao phòng có phòng đó', async () => {
    const project = await surveyedProject(ctx);
    const member = await createDesigner(ctx);
    const lead = await as(ctx, 'DESIGNER');
    await ctx
      .http()
      .post(`/projects/${project.id}/members`)
      .set(await as(ctx, 'STAFF'))
      .send({ designerId: member.id })
      .expect(st(201));
    const detail = await ctx.http().get(`/projects/${project.id}`).set(lead).expect(st(200));
    const apartmentId = detail.body.apartmentId ?? detail.body.apartment?.id;
    const rooms = await ctx.http().get(`/apartments/${apartmentId}/rooms`).set(await as(ctx, 'STAFF')).expect(st(200));
    const roomId = listOf<{ id: string }>(rooms.body)[0].id;
    await ctx
      .http()
      .put(`/projects/${project.id}/room-assignments`)
      .set(lead)
      .send({ assignments: [{ roomId, designerId: member.id }] })
      .expect(st(200));
    const list = await ctx.http().get(`/projects/${project.id}/room-assignments`).set(lead).expect(st(200));
    expect(JSON.stringify(list.body)).toContain(roomId);
    expect(JSON.stringify(list.body)).toContain(member.id);
  });

  it('IT-FE03-11 - giao phòng cho Designer không thuộc dự án → 422 DESIGNER_NOT_IN_PROJECT', async () => {
    const project = await surveyedProject(ctx);
    const outsider = await createDesigner(ctx);
    const lead = await as(ctx, 'DESIGNER');
    const detail = await ctx.http().get(`/projects/${project.id}`).set(lead).expect(st(200));
    const apartmentId = detail.body.apartmentId ?? detail.body.apartment?.id;
    const rooms = await ctx.http().get(`/apartments/${apartmentId}/rooms`).set(await as(ctx, 'STAFF')).expect(st(200));
    const res = await ctx
      .http()
      .put(`/projects/${project.id}/room-assignments`)
      .set(lead)
      .send({ assignments: [{ roomId: listOf<{ id: string }>(rooms.body)[0].id, designerId: outsider.id }] })
      .expect(st(422));
    expect(res.body.code).toBe('DESIGNER_NOT_IN_PROJECT');
  });

  it('IT-FE03-12 - khảo sát xác nhận xong: Customer thấy căn hộ và đúng số phòng đã đo', async () => {
    const project = await surveyedProject(ctx);
    const customer = await as(ctx, 'CUSTOMER');
    const detail = await ctx.http().get(`/projects/${project.id}`).set(customer).expect(st(200));
    const apartmentId = detail.body.apartmentId ?? detail.body.apartment?.id;
    expect(apartmentId).toEqual(expect.any(String));
    const list = await ctx.http().get('/apartments').set(customer).expect(st(200));
    expect(listOf<{ id: string }>(list.body).map((a) => a.id)).toContain(apartmentId);
    const rooms = await ctx.http().get(`/apartments/${apartmentId}/rooms`).set(customer).expect(st(200));
    expect(listOf(rooms.body)).toHaveLength(2);
  });
});
