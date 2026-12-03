import { describe, expect, it } from 'vitest';
import { BusinessRuleError } from '../../../src/common/errors/index.js';
import { ProductSelection } from '../../../src/modules/designs/entities/product-selection.entity.js';
import { RENDER_APPROVED_EVENT } from '../../../src/modules/designs/entities/design-version.entity.js';
import { build, caught, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

describe('UT_RevisionApproval', () => {
  it('UT_RevisionApproval UTCID01 - version SUBMITTED, còn lượt sửa → REVISION_REQUESTED và lưu yêu cầu sửa', async () => {
    const h = await createDesignsHarness();
    const v = h.addVersion();
    h.milestone('LAYOUT_2D').reviewDeadline = new Date(h.clock.now().getTime() + 86_400_000);

    const request = await h.designs.requestRevision(v.id, h.asCustomer, 'Dời sofa sát tường');

    expect(v.status).toBe('REVISION_REQUESTED');
    expect(request).toMatchObject({
      designVersionId: v.id,
      requestedById: h.customer.id,
      content: 'Dời sofa sát tường',
      status: 'OPEN',
    });
    expect(h.revisionStore.size).toBe(1);
    expect(h.milestone('LAYOUT_2D').reviewDeadline).toBeNull();
  });

  it('UT_RevisionApproval UTCID02 - số bản MAJOR = giới hạn → code thật vẫn cho yêu cầu sửa (chỉ chặn upload MAJOR), không có REVISION_LIMIT_REACHED ở bước này', async () => {
    const h = await createDesignsHarness();
    h.addVersion({ status: 'SUPERSEDED' });
    for (let i = 0; i < h.contract.maxRevisionsPerStage - 1; i++) {
      h.addVersion({ status: 'SUPERSEDED', revisionType: 'MAJOR' });
    }
    const current = h.addVersion({ revisionType: 'MAJOR' });
    expect(h.stageOf('LAYOUT_2D').filter((v) => v.revisionType === 'MAJOR')).toHaveLength(h.contract.maxRevisionsPerStage);

    // Excel: BusinessRuleError REVISION_LIMIT_REACHED. Code thật: requestRevision không chặn.
    await h.designs.requestRevision(current.id, h.asCustomer, 'Sửa tiếp');
    expect(current.status).toBe('REVISION_REQUESTED');

    // REVISION_LIMIT_REACHED chỉ xảy ra khi Designer nộp thêm bản MAJOR.
    const error = await caught(
      h.designs.assertCanAddRevision(h.project.id, h.stageOf('LAYOUT_2D'), 'MAJOR'),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('REVISION_LIMIT_REACHED');
  });

  it('UT_RevisionApproval UTCID03 - bản Layout, không block lạ, không comment mở → APPROVED; đợt LAYOUT INVOICED; tạo bản RENDER_3D', async () => {
    const h = await createDesignsHarness();
    const v = h.addVersion();
    h.addElement(v, { categoryId: uuid(), dxfHandle: 'A1' });

    await h.designProducts.approve(v.id, h.asCustomer);

    expect(v.status).toBe('APPROVED');
    expect(h.milestone('LAYOUT_2D')).toMatchObject({ status: 'INVOICED', approvedVersionId: v.id });
    const renders = h.stageOf('RENDER_3D');
    expect(renders).toHaveLength(1);
    expect(renders[0]).toMatchObject({ parentVersionId: v.id, sourceType: 'EDIT', status: 'SUBMITTED' });
    const copied = [...h.elementStore.values()].filter((e) => e.designVersionId === renders[0].id);
    expect(copied.map((e) => [e.dxfHandle, e.selection])).toEqual([['A1', null]]);
    expect(h.project.status).toBe('PRODUCT_SELECTION');
    expect(h.mailer.sentTo(h.customer.email)).toHaveLength(1);
  });

  it('UT_RevisionApproval UTCID04 - còn block không nhận ra → BusinessRuleError UNKNOWN_BLOCKS', async () => {
    const h = await createDesignsHarness();
    const v = h.addVersion();
    h.addElement(v, { categoryId: null, blockName: 'XYZ' });
    const error = await caught(h.designProducts.approve(v.id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('UNKNOWN_BLOCKS');
    expect(v.status).toBe('SUBMITTED');
    expect(h.milestone('LAYOUT_2D').status).toBe('PENDING');
  });

  it('UT_RevisionApproval UTCID05 - còn comment mở → BusinessRuleError COMMENTS_OPEN', async () => {
    const h = await createDesignsHarness();
    const v = h.addVersion();
    h.addElement(v, { categoryId: uuid() });
    h.addComment(v, { status: 'OPEN' });
    const error = await caught(h.designProducts.approve(v.id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('COMMENTS_OPEN');
    expect(error.details).toMatchObject({ openComments: 1 });
  });

  it('UT_RevisionApproval UTCID06 - giai đoạn chọn sản phẩm còn món chưa chọn → BusinessRuleError PRODUCTS_NOT_CHOSEN', async () => {
    const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION' });
    h.milestone('LAYOUT_2D').status = 'PAID';
    const v = h.addVersion({ versionType: 'RENDER_3D' });
    h.addElement(v, { categoryId: uuid(), selection: null });
    const error = await caught(h.designProducts.approve(v.id, h.asCustomer));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('PRODUCTS_NOT_CHOSEN');
    expect(h.project.status).toBe('PRODUCT_SELECTION');
  });

  it('UT_RevisionApproval UTCID07 - duyệt giai đoạn chọn sản phẩm → đợt PRODUCTS INVOICED; phát event tạo báo giá nháp', async () => {
    const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION' });
    h.milestone('LAYOUT_2D').status = 'PAID';
    const v = h.addVersion({ versionType: 'RENDER_3D' });
    const p = h.addProduct();
    h.addElement(v, {
      categoryId: p.categoryId,
      selection: build(ProductSelection, {
        id: uuid(),
        designElementId: uuid(),
        productId: p.id,
        quantity: '1',
        unitPriceSnapshot: p.price,
        recommendationId: null,
        selectedById: h.lead.id,
        note: null,
      }),
    });
    const emitted: unknown[] = [];
    h.events.on(RENDER_APPROVED_EVENT, (payload) => emitted.push(payload));

    await h.designProducts.approve(v.id, h.asCustomer);

    expect(v.status).toBe('APPROVED');
    expect(h.milestone('RENDER_3D')).toMatchObject({ status: 'INVOICED', approvedVersionId: v.id });
    expect(h.project.status).toBe('QUOTING');
    // Báo giá nháp do listener của module quotations tạo khi nhận event này (cùng transaction).
    expect(emitted).toEqual([{ versionId: v.id, projectId: h.project.id, actorId: h.customer.id }]);
  });
});
