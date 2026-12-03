import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  as,
  DXF_KNOWN,
  projectInProductSelection,
  projectWithConcept,
  st,
  stageVersions,
  uploadLayout,
} from '../../helpers/e2e/flows.js';

/** FE-09: góp ý (comment ghim), yêu cầu sửa, bản sửa MINOR / MAJOR, so sánh version. */
describe('Design review, comments & revisions API (FE-09)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  type Layout = { id: string; status: string; floors: { id: string }[] };

  async function submittedLayout() {
    const { project } = await projectWithConcept(ctx);
    const up = await uploadLayout(ctx, project.id, {}, DXF_KNOWN);
    expect(up.status).toBe(201);
    return { project, layout: up.body as Layout };
  }

  async function comment(layout: Layout, content = 'Tủ áo nên đổi sang cửa lùa') {
    const res = await ctx
      .http()
      .post(`/design-versions/${layout.id}/comments`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ content, floorId: layout.floors[0].id, pinPosition: { x: 3.2, y: 1.5 } })
      .expect(st(201));
    return res.body as { id: string; status: string };
  }

  const changeStatus = async (commentId: string, role: 'CUSTOMER' | 'DESIGNER', body: object) =>
    ctx.http().patch(`/comments/${commentId}/status`).set(await as(ctx, role)).send(body);

  it('IT-FE09-01 - Customer ghim comment lên mặt bằng → 201 OPEN; Lead thấy comment trong danh sách', async () => {
    const { layout } = await submittedLayout();
    const c = await comment(layout);
    expect(c.status).toBe('OPEN');
    const list = await ctx.http().get(`/design-versions/${layout.id}/comments`).set(await as(ctx, 'DESIGNER')).expect(st(200));
    expect(JSON.stringify(list.body)).toContain(c.id);
  });

  it('IT-FE09-02 - Lead đánh dấu đã xử lý → ADDRESSED; Customer chấp nhận → RESOLVED', async () => {
    const { layout } = await submittedLayout();
    const c = await comment(layout);
    const addressed = await changeStatus(c.id, 'DESIGNER', { action: 'ADDRESS', reply: 'Đã đổi sang cửa lùa' });
    expect(addressed.status).toBe(200);
    expect(addressed.body.status).toBe('ADDRESSED');
    const resolved = await changeStatus(c.id, 'CUSTOMER', { action: 'ACCEPT' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.status).toBe('RESOLVED');
  });

  it('IT-FE09-03 - Customer chấp nhận comment còn OPEN (chưa xử lý) → 422 INVALID_COMMENT_STATUS_TRANSITION', async () => {
    const { layout } = await submittedLayout();
    const c = await comment(layout);
    const res = await changeStatus(c.id, 'CUSTOMER', { action: 'ACCEPT' });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INVALID_COMMENT_STATUS_TRANSITION');
  });

  it('IT-FE09-04 - Customer yêu cầu sửa → v1 REVISION_REQUESTED; Lead upload v2 MAJOR → v1 SUPERSEDED; so sánh v2 với v1 → 200', async () => {
    const { project, layout } = await submittedLayout();
    await ctx
      .http()
      .post(`/design-versions/${layout.id}/revision-requests`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ content: 'Phòng ngủ cần thêm bàn làm việc' })
      .expect(st(201));
    let [v1] = await stageVersions(ctx, project.id, 'LAYOUT_2D');
    expect(v1.status).toBe('REVISION_REQUESTED');
    const v2 = await uploadLayout(ctx, project.id, { title: 'Mặt bằng v2', revisionType: 'MAJOR' }, DXF_KNOWN);
    expect(v2.status).toBe(201);
    expect(v2.body).toMatchObject({ versionNo: 2, status: 'SUBMITTED', revisionType: 'MAJOR' });
    [v1] = await stageVersions(ctx, project.id, 'LAYOUT_2D');
    expect(v1.status).toBe('SUPERSEDED');
    const cmp = await ctx
      .http()
      .get(`/design-versions/${v2.body.id}/comparison`)
      .query({ with: layout.id })
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(200));
    expect(cmp.body).toEqual(expect.any(Object));
  });

  it('IT-FE09-05 - upload bản thứ 2 không chọn MINOR/MAJOR → 422 REVISION_TYPE_REQUIRED', async () => {
    const { project } = await submittedLayout();
    const res = await uploadLayout(ctx, project.id, { title: 'Mặt bằng v2' }, DXF_KNOWN);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('REVISION_TYPE_REQUIRED');
  });

  it('IT-FE09-06 - vượt số lượt sửa MAJOR của hợp đồng (2) → 422 REVISION_LIMIT_REACHED; MINOR vẫn được', async () => {
    const { project } = await submittedLayout();
    for (const n of [2, 3]) {
      const ok = await uploadLayout(ctx, project.id, { title: `Mặt bằng v${n}`, revisionType: 'MAJOR' }, DXF_KNOWN);
      expect(ok.status).toBe(201);
    }
    const res = await uploadLayout(ctx, project.id, { title: 'Mặt bằng v4', revisionType: 'MAJOR' }, DXF_KNOWN);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('REVISION_LIMIT_REACHED');
    expect(res.body.details).toMatchObject({ used: 2, limit: 2 });
    const minor = await uploadLayout(ctx, project.id, { title: 'Mặt bằng v4', revisionType: 'MINOR' }, DXF_KNOWN);
    expect(minor.status).toBe(201);
  });

  it('IT-FE09-07 - Customer duyệt bản RENDER_3D hệ thống vừa tạo (Lead chưa lưu) → 422 VERSION_NOT_SUBMITTED_BY_DESIGNER', async () => {
    const { project } = await projectInProductSelection(ctx);
    const [render] = await stageVersions(ctx, project.id, 'RENDER_3D');
    expect(render.awaitingDesigner).toBe(true);
    const res = await ctx
      .http()
      .post(`/design-versions/${render.id}/approval`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(422));
    expect(res.body.code).toBe('VERSION_NOT_SUBMITTED_BY_DESIGNER');
  });
});
