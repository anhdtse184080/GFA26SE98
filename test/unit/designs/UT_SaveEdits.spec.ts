import { describe, expect, it } from 'vitest';
import {
  BadRequestError,
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
} from '../../../src/common/errors/index.js';
import type { SaveEditInput } from '../../../src/modules/designs/design-products.service.js';
import { caught, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

/** Giai đoạn chọn sản phẩm: đợt LAYOUT_2D đã PAID, bản RENDER_3D hiện tại do Lead nộp, 1 món sofa chưa chọn đồ. */
async function setup() {
  const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION' });
  h.milestone('LAYOUT_2D').status = 'PAID';
  const categoryId = uuid();
  const v1 = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT' });
  const sofa = h.addElement(v1, { categoryId, dxfHandle: 'S1' });
  const product = h.addProduct({ categoryId, blockCode: 'SOFA-DA', price: '15000000.00' } as never);
  return { h, v1, sofa, product, categoryId };
}

const edit = (overrides: Partial<SaveEditInput> = {}): SaveEditInput => ({
  title: 'Chọn sofa',
  description: null,
  revisionType: 'MINOR',
  selections: [],
  overrides: [],
  chooseAllRemaining: false,
  addressedCommentIds: [],
  roomDraftIds: [],
  overBudgetReason: null,
  ...overrides,
});

describe('UT_SaveEdits', () => {
  it('UT_SaveEdits UTCID01 - version mới nhất, Lead, đổi sản phẩm → tạo version EDIT (MINOR) mới', async () => {
    const { h, v1, sofa, product } = await setup();

    const saved = await h.designProducts.saveEdit(
      v1.id,
      h.asLead,
      edit({ selections: [{ elementId: sofa.id, productId: product.id }] }),
    );

    expect(saved.version).toMatchObject({
      versionType: 'RENDER_3D',
      versionNo: 2,
      revisionType: 'MINOR',
      sourceType: 'EDIT',
      status: 'SUBMITTED',
      parentVersionId: v1.id,
    });
    expect(v1.status).toBe('SUPERSEDED');
    expect(saved.elements).toHaveLength(1);
    expect(saved.elements[0].selection).toMatchObject({
      productId: product.id,
      unitPriceSnapshot: '15000000.00',
      selectedById: h.lead.id,
    });
    expect(saved.provisionalTotal).toBe('15000000.00');
  });

  it('UT_SaveEdits UTCID02 - không phải version mới nhất → ConflictError VERSION_NOT_CURRENT', async () => {
    const { h, v1, sofa, product } = await setup();
    v1.status = 'SUPERSEDED';
    h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT', revisionType: 'MINOR', parentVersionId: v1.id });

    const error = await caught(
      h.designProducts.saveEdit(
        v1.id,
        h.asLead,
        edit({ selections: [{ elementId: sofa.id, productId: product.id }] }),
      ),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('VERSION_NOT_CURRENT');
    expect(h.stageOf('RENDER_3D')).toHaveLength(2);
  });

  it('UT_SaveEdits UTCID03 - sửa món trong phòng đã giao cho Member → ForbiddenError ROOM_ASSIGNED_TO_MEMBER', async () => {
    const { h, v1, sofa, product } = await setup();
    h.members.findAssignments.mockResolvedValue([
      { projectId: h.project.id, roomId: sofa.roomId, designerId: uuid() } as never,
    ]);

    const error = await caught(
      h.designProducts.saveEdit(
        v1.id,
        h.asLead,
        edit({ selections: [{ elementId: sofa.id, productId: product.id }] }),
      ),
    );
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('ROOM_ASSIGNED_TO_MEMBER');
    expect(error.details).toMatchObject({ roomIds: [sofa.roomId] });
    expect(v1.status).toBe('SUBMITTED');
  });

  it('UT_SaveEdits UTCID04 - số bản MAJOR = giới hạn hợp đồng, lưu MAJOR → BusinessRuleError REVISION_LIMIT_REACHED', async () => {
    const { h, v1, product, categoryId } = await setup();
    v1.status = 'SUPERSEDED';
    let current = v1;
    for (let i = 0; i < h.contract.maxRevisionsPerStage; i++) {
      current.status = 'SUPERSEDED';
      current = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT', revisionType: 'MAJOR', parentVersionId: current.id });
    }
    const element = h.addElement(current, { categoryId });

    const error = await caught(
      h.designProducts.saveEdit(
        current.id,
        h.asLead,
        edit({ revisionType: 'MAJOR', selections: [{ elementId: element.id, productId: product.id }] }),
      ),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('REVISION_LIMIT_REACHED');
    expect(error.details).toMatchObject({ used: 3, limit: 3 });
    expect(current.status).toBe('SUBMITTED');
  });

  it('UT_SaveEdits UTCID05 - addressedCommentIds có id sai → BadRequestError INVALID_ADDRESSED_COMMENTS', async () => {
    const { h, v1, sofa, product } = await setup();
    const wrongId = uuid();
    const error = await caught(
      h.designProducts.saveEdit(
        v1.id,
        h.asLead,
        edit({ selections: [{ elementId: sofa.id, productId: product.id }], addressedCommentIds: [wrongId] }),
      ),
    );
    expect(error).toBeInstanceOf(BadRequestError);
    expect(error.code).toBe('INVALID_ADDRESSED_COMMENTS');
    expect(JSON.stringify(error.details)).toContain(wrongId);
  });

  it('UT_SaveEdits UTCID06 - addressedCommentIds hợp lệ → comment ADDRESSED với addressed_in_version_id = bản mới', async () => {
    const { h, v1, sofa, product } = await setup();
    const comment = h.addComment(v1, { designElementId: sofa.id });

    const saved = await h.designProducts.saveEdit(
      v1.id,
      h.asLead,
      edit({ selections: [{ elementId: sofa.id, productId: product.id }], addressedCommentIds: [comment.id] }),
    );

    expect(comment.status).toBe('ADDRESSED');
    expect(comment.addressedInVersionId).toBe(saved.version.id);
  });
});
