import { describe, expect, it } from 'vitest';
import { BusinessRuleError, NotFoundError } from '../../../src/common/errors/index.js';
import { authOf, caught, makeUser } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

async function setup() {
  const h = await createDesignsHarness();
  const v = h.addVersion();
  const element = h.addElement(v, { dxfHandle: 'A1', position: { x: 2, y: 3, rotation_deg: 0 } });
  return { h, v, element };
}

describe('UT_Comments', () => {
  it('UT_Comments UTCID01 - customer comment trên một món → lưu comment OPEN', async () => {
    const { h, v, element } = await setup();
    await h.designComments.createComment(v.id, h.asCustomer, {
      content: 'Sofa to quá',
      designElementId: element.id,
    });
    const saved = [...h.commentStore.values()];
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      designVersionId: v.id,
      designElementId: element.id,
      floorId: element.floorId,
      authorId: h.customer.id,
      status: 'OPEN',
      parentCommentId: null,
    });
    expect(saved[0].pinPosition).not.toBeNull();
  });

  it('UT_Comments UTCID02 - trả lời một comment → lưu reply có parent (code thật: reply lưu status OPEN nhưng không tính trong luồng trạng thái)', async () => {
    const { h, v } = await setup();
    const root = h.addComment(v);
    await h.designComments.createComment(v.id, h.asLead, {
      content: 'Em sẽ đổi mẫu nhỏ hơn',
      parentCommentId: root.id,
    });
    const reply = [...h.commentStore.values()].find((c) => c.parentCommentId === root.id)!;
    expect(reply).toMatchObject({
      designVersionId: v.id,
      authorId: h.lead.id,
      designElementId: null,
      pinPosition: null,
    });
    // Excel: "no status"; cột status NOT NULL nên reply ghi 'OPEN' (chỉ comment gốc mới đếm COMMENTS_OPEN).
    expect(reply.status).toBe('OPEN');
    expect(root.status).toBe('OPEN');
  });

  it('UT_Comments UTCID03 - Lead đánh dấu ADDRESS comment OPEN → ADDRESSED', async () => {
    const { h, v } = await setup();
    const root = h.addComment(v);
    await h.designComments.changeCommentStatus(root.id, h.asLead, { action: 'ADDRESS' });
    expect(root.status).toBe('ADDRESSED');
    expect(root.addressedInVersionId).toBe(v.id);
  });

  it('UT_Comments UTCID04 - customer ACCEPT comment đã ADDRESSED → RESOLVED', async () => {
    const { h, v } = await setup();
    const root = h.addComment(v, { status: 'ADDRESSED', addressedInVersionId: v.id });
    await h.designComments.changeCommentStatus(root.id, h.asCustomer, { action: 'ACCEPT' });
    expect(root.status).toBe('RESOLVED');
  });

  it('UT_Comments UTCID05 - customer REOPEN comment đã ADDRESSED → OPEN (kèm câu trả lời)', async () => {
    const { h, v } = await setup();
    const root = h.addComment(v, { status: 'ADDRESSED', addressedInVersionId: v.id });
    await h.designComments.changeCommentStatus(root.id, h.asCustomer, {
      action: 'REOPEN',
      reply: 'Vẫn còn to',
    });
    expect(root.status).toBe('OPEN');
    expect(root.addressedInVersionId).toBeNull();
    const reply = [...h.commentStore.values()].find((c) => c.parentCommentId === root.id)!;
    expect(reply.content).toBe('Vẫn còn to');
  });

  it('UT_Comments UTCID06 - customer ACCEPT comment đang OPEN → BusinessRuleError INVALID_COMMENT_STATUS_TRANSITION', async () => {
    const { h, v } = await setup();
    const root = h.addComment(v);
    const error = await caught(
      h.designComments.changeCommentStatus(root.id, h.asCustomer, { action: 'ACCEPT' }),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_COMMENT_STATUS_TRANSITION');
    expect(root.status).toBe('OPEN');
  });

  it('UT_Comments UTCID07 - người ngoài dự án comment → bị chặn (code thật NotFoundError PROJECT_NOT_FOUND, không phải Forbidden)', async () => {
    const { h, v } = await setup();
    const outsider = makeUser('CUSTOMER');
    const error = await caught(
      h.designComments.createComment(v.id, authOf(outsider), { content: 'Xin chào' }),
    );
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('PROJECT_NOT_FOUND');
    expect(h.commentStore.size).toBe(0);
  });

  it.each(['PRODUCT_SELECTION', 'QUOTING', 'COMPLETED'] as const)(
    'UT_Comments UTCID08 - dự án %s: comment / đổi trạng thái comment trên bản LAYOUT_2D → BusinessRuleError VERSION_LOCKED',
    async (status) => {
      const h = await createDesignsHarness({ projectStatus: status });
      const v = h.addVersion({ versionType: 'LAYOUT_2D', status: 'APPROVED' });
      const old = h.addComment(v, { status: 'ADDRESSED' });
      const error = await caught(h.designComments.createComment(v.id, h.asCustomer, { content: 'Thêm kệ' }));
      expect(error).toBeInstanceOf(BusinessRuleError);
      expect(error.code).toBe('VERSION_LOCKED');
      expect(error.message).toBe('Mặt bằng đã duyệt, không comment được nữa');
      const statusError = await caught(
        h.designComments.changeCommentStatus(old.id, h.asCustomer, { action: 'ACCEPT' }),
      );
      expect(statusError.code).toBe('VERSION_LOCKED');
      expect(h.commentStore.size).toBe(1);
    },
  );

  it('UT_Comments UTCID09 - dự án PRODUCT_SELECTION: comment trên bản RENDER_3D vẫn được', async () => {
    const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION' });
    h.addVersion({ versionType: 'LAYOUT_2D', status: 'APPROVED' });
    const render = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT' });
    await h.designComments.createComment(render.id, h.asCustomer, { content: 'Đèn tối quá' });
    expect(h.commentStore.size).toBe(1);
  });
});
