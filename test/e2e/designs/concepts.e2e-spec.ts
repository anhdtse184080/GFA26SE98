import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  approveVersion,
  as,
  createContract,
  listOf,
  PNG,
  projectInDesign,
  st,
  submitConcept,
  surveyedProject,
} from '../../helpers/e2e/flows.js';

/** FE-07: concept (moodboard) – tạo, nộp, khách duyệt / yêu cầu sửa. */
describe('Design concepts API (FE-07)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const createConcept = async (projectId: string, files: Buffer[] = [PNG, PNG]) => {
    const req = ctx
      .http()
      .post(`/projects/${projectId}/concepts`)
      .set(await as(ctx, 'DESIGNER'))
      .field('title', 'Concept Indochine')
      .field('description', 'Gỗ tối màu, gạch bông');
    files.forEach((f, i) => void req.attach('files', f, { filename: `moodboard-${i}.png`, contentType: 'image/png' }));
    return req;
  };

  it('IT-FE07-01 - Lead tạo concept với 2 ảnh → 201 DRAFT; Customer chưa thấy bản DRAFT', async () => {
    const { project } = await projectInDesign(ctx);
    const res = await createConcept(project.id);
    expect(res.status).toBe(201);
    expect(res.body.status).toBe('DRAFT');
    expect(res.body.images).toHaveLength(2);
    const seen = await ctx.http().get(`/projects/${project.id}/concepts`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    expect(listOf<{ id: string }>(seen.body).map((c) => c.id)).not.toContain(res.body.id);
  });

  it('IT-FE07-02 - Lead nộp concept → 200 SUBMITTED; Customer thấy concept trong danh sách', async () => {
    const { project } = await projectInDesign(ctx);
    const concept = await submitConcept(ctx, project.id);
    const seen = await ctx.http().get(`/projects/${project.id}/concepts`).set(await as(ctx, 'CUSTOMER')).expect(st(200));
    const item = listOf<{ id: string; status: string }>(seen.body).find((c) => c.id === concept.id);
    expect(item?.status).toBe('SUBMITTED');
  });

  it('IT-FE07-03 - ảnh concept không phải PNG/JPEG → 422 INVALID_CONCEPT_IMAGE', async () => {
    const { project } = await projectInDesign(ctx);
    const res = await createConcept(project.id, [Buffer.from('GIF89a giả ảnh')]);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('INVALID_CONCEPT_IMAGE');
  });

  it('IT-FE07-04 - tạo concept khi dự án chưa vào giai đoạn thiết kế (CONTRACT_PENDING) → 422 PROJECT_NOT_IN_DESIGN', async () => {
    const project = await surveyedProject(ctx);
    await createContract(ctx, project.id);
    const res = await createConcept(project.id);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('PROJECT_NOT_IN_DESIGN');
  });

  it('IT-FE07-05 - Customer duyệt concept → 200 APPROVED; tạo concept mới sau đó → 422 STAGE_ALREADY_APPROVED', async () => {
    const { project } = await projectInDesign(ctx);
    const concept = await submitConcept(ctx, project.id);
    const approved = await approveVersion(ctx, concept.id);
    expect(approved.status).toBe('APPROVED');
    const res = await createConcept(project.id);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('STAGE_ALREADY_APPROVED');
  });

  it('IT-FE07-06 - Customer yêu cầu sửa concept (concept chỉ được chọn, không sửa vòng) → 422 CONCEPT_NOT_SUPPORTED', async () => {
    const { project } = await projectInDesign(ctx);
    const concept = await submitConcept(ctx, project.id);
    const res = await ctx
      .http()
      .post(`/design-versions/${concept.id}/revision-requests`)
      .set(await as(ctx, 'CUSTOMER'))
      .send({ content: 'Muốn tông màu sáng hơn' })
      .expect(st(422));
    expect(res.body.code).toBe('CONCEPT_NOT_SUPPORTED');
    const v = await ctx.http().get(`/projects/${project.id}/concepts`).set(await as(ctx, 'DESIGNER')).expect(st(200));
    expect(listOf<{ id: string; status: string }>(v.body).find((c) => c.id === concept.id)?.status).toBe('SUBMITTED');
  });
});
