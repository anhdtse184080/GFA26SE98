import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  approveVersion,
  as,
  DXF_KNOWN,
  getContract,
  milestoneOf,
  payMilestone,
  projectInDesign,
  projectWithConcept,
  st,
  stageVersions,
  uploadLayout,
} from '../../helpers/e2e/flows.js';

/** FE-08: mặt bằng bố trí 2D từ file DXF – upload, nhận diện block, duyệt, tải file. */
describe('Layout 2D API (FE-08)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  type Layout = {
    id: string;
    status: string;
    floors: { id: string; scene: { rooms: unknown[] } }[];
    elements: { blockName: string; category: { code: string } | null }[];
  };

  it('IT-FE08-01 - upload mặt bằng khi concept chưa được duyệt → 422 CONCEPT_NOT_APPROVED', async () => {
    const { project } = await projectInDesign(ctx);
    const res = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('CONCEPT_NOT_APPROVED');
  });

  it('IT-FE08-02 - upload DXF hợp lệ → 201 SUBMITTED, đọc được tầng, phòng và món có danh mục', async () => {
    const { project } = await projectWithConcept(ctx);
    const res = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    expect(res.status).toBe(201);
    const body = res.body as Layout;
    expect(body.status).toBe('SUBMITTED');
    expect(body.floors).toHaveLength(1);
    expect(body.floors[0].scene.rooms.length).toBeGreaterThan(0);
    expect(body.elements.length).toBe(42);
    expect(body.elements.every((e) => e.category !== null)).toBe(true);
  });

  it('IT-FE08-03 - upload file không phải DXF → 400 VALIDATION_ERROR', async () => {
    const { project } = await projectWithConcept(ctx);
    const res = await uploadLayout(ctx, project.id, {}, Buffer.from('%PDF-1.4 không phải bản vẽ'));
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('VALIDATION_ERROR');
  });

  it('IT-FE08-04 - duyệt mặt bằng còn block chưa nhận ra danh mục → 422 UNKNOWN_BLOCKS kèm danh sách block', async () => {
    const { project } = await projectWithConcept(ctx);
    const up = await uploadLayout(ctx, project.id);
    expect(up.status).toBe(201);
    const res = await ctx
      .http()
      .post(`/design-versions/${up.body.id}/approval`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(422));
    expect(res.body.code).toBe('UNKNOWN_BLOCKS');
    const names = (res.body.details.unknownBlocks as { blockName: string }[]).map((b) => b.blockName);
    expect(names).toEqual(expect.arrayContaining(['CHAIR-01', 'LIGHT-DOWN']));
  });

  it('IT-FE08-05 - duyệt mặt bằng khi còn comment OPEN → 422 COMMENTS_OPEN', async () => {
    const { project } = await projectWithConcept(ctx);
    const up = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    const layout = up.body as Layout;
    const customer = await as(ctx, 'CUSTOMER');
    await ctx
      .http()
      .post(`/design-versions/${layout.id}/comments`)
      .set(customer)
      .send({ content: 'Dời sofa sát tường', floorId: layout.floors[0].id, pinPosition: { x: 2, y: 2 } })
      .expect(st(201));
    const res = await ctx.http().post(`/design-versions/${layout.id}/approval`).set(customer).expect(st(422));
    expect(res.body.code).toBe('COMMENTS_OPEN');
  });

  it('IT-FE08-06 - duyệt mặt bằng hợp lệ → 200 APPROVED; tạo bản RENDER_3D đầu, đợt LAYOUT_2D INVOICED, dự án PRODUCT_SELECTION', async () => {
    const { project } = await projectWithConcept(ctx);
    const up = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    const approved = await approveVersion(ctx, up.body.id);
    expect(approved.status).toBe('APPROVED');
    const renders = await stageVersions(ctx, project.id, 'RENDER_3D');
    expect(renders).toHaveLength(1);
    expect(renders[0].awaitingDesigner).toBe(true);
    expect(milestoneOf(await getContract(ctx, project.id), 'LAYOUT_2D').status).toBe('INVOICED');
    const p = await ctx.http().get(`/projects/${project.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(p.body.status).toBe('PRODUCT_SELECTION');
  });

  it('IT-FE08-07 - tải DXF mặt bằng: Lead tải được (200); Customer bị chặn 403 DOWNLOAD_FORBIDDEN (NOT_APPROVED, chỉ tải bản bàn giao)', async () => {
    const { project } = await projectWithConcept(ctx);
    const up = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    await approveVersion(ctx, up.body.id);
    await payMilestone(ctx, milestoneOf(await getContract(ctx, project.id), 'LAYOUT_2D').id);
    const file = await ctx.http().get(`/design-versions/${up.body.id}/file`).set(await as(ctx, 'DESIGNER')).expect(st(200));
    expect(String(file.text ?? file.body)).toContain('SECTION');
    const blocked = await ctx
      .http()
      .get(`/design-versions/${up.body.id}/file`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(403));
    expect(blocked.body.code).toBe('DOWNLOAD_FORBIDDEN');
    expect(blocked.body.details.reason).toBe('NOT_APPROVED');
  });

  it('IT-FE08-09 - khách mở lại mặt bằng: comment lý do RESOLVED (systemKind REOPEN_REASON), tiêu đề tiếng Anh; khách duyệt ngay bản mở lại → 200', async () => {
    const { project } = await projectWithConcept(ctx);
    const up = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    await approveVersion(ctx, up.body.id);
    const customer = await as(ctx, 'CUSTOMER');
    const reopened = await ctx
      .http()
      .post(`/design-versions/${up.body.id}/layout-reopening`)
      .set(customer)
      .send({ reason: 'Muốn đổi vị trí giường' })
      .expect(st(200));
    const version = reopened.body.version ?? reopened.body;
    expect(version.title).toBe("Reopened from v1 at the homeowner's request");

    const comments = await ctx
      .http()
      .get(`/design-versions/${version.id}/comments`)
      .set(await as(ctx, 'DESIGNER'))
      .expect(st(200));
    expect(comments.body.items).toEqual([
      expect.objectContaining({ content: 'Muốn đổi vị trí giường', status: 'RESOLVED', systemKind: 'REOPEN_REASON' }),
    ]);

    const approved = await approveVersion(ctx, version.id);
    expect(approved.status).toBe('APPROVED');
    const renders = await stageVersions(ctx, project.id, 'RENDER_3D');
    expect(renders.at(-1)).toMatchObject({ status: 'SUBMITTED', awaitingDesigner: true });
  });
});
