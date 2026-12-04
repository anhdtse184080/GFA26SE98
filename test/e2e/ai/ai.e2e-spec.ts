import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  as,
  createProject,
  getContract,
  listOf,
  milestoneOf,
  payMilestone,
  projectInProductSelection,
  seedProductsFor,
  st,
  stageVersions,
  versionDetail,
} from '../../helpers/e2e/flows.js';

/** FE-12: trợ lý AI hỏi đáp theo dự án (SSE); FE-13: AI gợi ý bộ sản phẩm cho bản RENDER_3D. */
describe('AI assistant & recommendations API (FE-12, FE-13)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const newConversation = async (projectId: string, role: 'CUSTOMER' | 'DESIGNER' = 'CUSTOMER') =>
    ctx
      .http()
      .post(`/projects/${projectId}/ai-conversations`)
      .set(await as(ctx, role))
      .send({ title: 'Hỏi về phong cách' })
      .expect(st(201));

  // ---------------- FE-12 ----------------

  it('IT-FE12-01 - Customer mở hội thoại AI trong dự án của mình → 201; danh sách hội thoại có hạn mức AI', async () => {
    const project = await createProject(ctx);
    const conv = await newConversation(project.id);
    expect(conv.body.id).toEqual(expect.any(String));
    const list = await ctx
      .http()
      .get(`/projects/${project.id}/ai-conversations`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(200));
    expect(JSON.stringify(list.body)).toContain(conv.body.id);
    expect(JSON.stringify(list.body)).toMatch(/quota/i);
  });

  it('IT-FE12-02 - gửi câu hỏi → 200 text/event-stream có delta + done; lịch sử lưu tin USER và ASSISTANT', async () => {
    const project = await createProject(ctx);
    const conv = await newConversation(project.id);
    ctx.fakes.ai.mode = 'fixed';
    ctx.fakes.ai.reply = 'Phong cách Japandi hợp với căn hộ nhỏ.';
    const res = await ctx
      .http()
      .post(`/ai-conversations/${conv.body.id}/messages`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ content: 'Căn 70m2 nên chọn phong cách nào?' })
      .buffer(true)
      .parse((r, cb) => {
        let data = '';
        r.on('data', (c: Buffer) => (data += c.toString()));
        r.on('end', () => cb(null, data));
      })
      .expect(st(200));
    expect(res.headers['content-type']).toContain('text/event-stream');
    expect(res.body).toContain('event: delta');
    expect(res.body).toContain('event: done');
    const msgs = await ctx
      .http()
      .get(`/ai-conversations/${conv.body.id}/messages`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(200));
    const roles = listOf<{ role: string }>(msgs.body).map((m) => m.role);
    expect(roles).toEqual(expect.arrayContaining(['USER', 'ASSISTANT']));
  });

  it('IT-FE12-03 - nhà cung cấp AI chưa cấu hình → 503 AI_PROVIDER_NOT_CONFIGURED', async () => {
    const project = await createProject(ctx);
    const conv = await newConversation(project.id);
    ctx.fakes.ai.configured = false;
    try {
      const res = await ctx
        .http()
        .post(`/ai-conversations/${conv.body.id}/messages`)
        .set(await as(ctx, 'CUSTOMER'))
        .send({ content: 'Xin chào' })
        .expect(st(503));
      expect(res.body.code).toBe('AI_PROVIDER_NOT_CONFIGURED');
    } finally {
      ctx.fakes.ai.configured = true;
    }
  });

  it('IT-FE12-04 - xem hội thoại AI của người khác → 404 AI_CONVERSATION_NOT_FOUND', async () => {
    const project = await createProject(ctx);
    const conv = await newConversation(project.id, 'CUSTOMER');
    const res = await ctx
      .http()
      .get(`/ai-conversations/${conv.body.id}`)
      .set(await as(ctx, 'STAFF'))
      .expect(st(404));
    expect(res.body.code).toBe('AI_CONVERSATION_NOT_FOUND');
  });

  // ---------------- FE-13 ----------------

  async function renderReady() {
    const base = await projectInProductSelection(ctx);
    await payMilestone(ctx, milestoneOf(await getContract(ctx, base.project.id), 'LAYOUT_2D').id);
    await seedProductsFor(ctx, base.categoryCodes);
    const [render] = await stageVersions(ctx, base.project.id, 'RENDER_3D');
    const { elements } = await versionDetail(ctx, render.id);
    const elementIds = elements.filter((e) => e.category?.code === 'SOFA' || e.category?.code === 'COFFEE_TABLE').map((e) => e.id);
    return { ...base, render, elementIds };
  }

  it('IT-FE13-01 - Lead yêu cầu AI gợi ý cho bản RENDER_3D → 201, có phương án sản phẩm; xem lại được', async () => {
    const { render, elementIds } = await renderReady();
    ctx.fakes.ai.reply = '{"ranking":[0],"reasons":["Phù hợp ngân sách"]}';
    const res = await ctx
      .http()
      .post(`/design-versions/${render.id}/ai-recommendations`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ elementIds, note: 'Ưu tiên gỗ sáng màu' })
      .expect(st(201));
    expect(res.body.id).toEqual(expect.any(String));
    expect(JSON.stringify(res.body)).toMatch(/candidates|items/);
    await ctx.http().get(`/ai-recommendations/${res.body.id}`).set(await as(ctx, 'DESIGNER')).expect(st(200));
  });

  it('IT-FE13-02 - yêu cầu gợi ý trên bản mặt bằng (không phải RENDER_3D) → 422 VERSION_NOT_EDITABLE', async () => {
    const { project } = await renderReady();
    const [layout] = await stageVersions(ctx, project.id, 'LAYOUT_2D');
    const res = await ctx
      .http()
      .post(`/design-versions/${layout.id}/ai-recommendations`)
      .set(await as(ctx, 'DESIGNER'))
      .send({})
      .expect(st(422));
    expect(res.body.code).toBe('VERSION_NOT_EDITABLE');
  });

  it('IT-FE13-03 - chấp nhận phương án với chỉ số không tồn tại → 400 INVALID_CANDIDATE_INDEX', async () => {
    const { render, elementIds } = await renderReady();
    const rec = await ctx
      .http()
      .post(`/design-versions/${render.id}/ai-recommendations`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ elementIds })
      .expect(st(201));
    const res = await ctx
      .http()
      .post(`/ai-recommendations/${rec.body.id}/acceptance`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ candidateIndex: 99 })
      .expect(st(400));
    expect(res.body.code).toBe('INVALID_CANDIDATE_INDEX');
  });

  it('IT-FE13-04 - Customer gọi API gợi ý của Designer → 403; AI chưa cấu hình → 503 AI_PROVIDER_NOT_CONFIGURED', async () => {
    const { render } = await renderReady();
    await ctx
      .http()
      .post(`/design-versions/${render.id}/ai-recommendations`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({})
      .expect(st(403));
    ctx.fakes.ai.configured = false;
    try {
      const res = await ctx
        .http()
        .post(`/design-versions/${render.id}/ai-recommendations`)
        .set(await as(ctx, 'DESIGNER'))
        .send({})
        .expect(st(503));
      expect(res.body.code).toBe('AI_PROVIDER_NOT_CONFIGURED');
    } finally {
      ctx.fakes.ai.configured = true;
    }
  });
});
