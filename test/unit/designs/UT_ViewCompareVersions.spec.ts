import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ForbiddenError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import { ProductSelection } from '../../../src/modules/designs/entities/product-selection.entity.js';
import { build, caught, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

const selectionOf = (productId: string, price: string, selectedById: string) =>
  build(ProductSelection, {
    id: uuid(),
    designElementId: uuid(),
    productId,
    quantity: '1',
    unitPriceSnapshot: price,
    recommendationId: null,
    selectedById,
    note: null,
  });

describe('UT_ViewCompareVersions', () => {
  it('UT_ViewCompareVersions UTCID01 - customer xem version của dự án mình → version kèm món và giá', async () => {
    const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION' });
    const v = h.addVersion({ versionType: 'RENDER_3D' });
    const p = h.addProduct({ price: '12000000.00' });
    h.addElement(v, { dxfHandle: 'A1', selection: selectionOf(p.id, '12000000.00', h.lead.id) });
    h.addElement(v, { dxfHandle: 'B2', selection: null });

    const detail = await h.designs.getVersion(v.id, h.asCustomer);

    expect(detail.version.id).toBe(v.id);
    expect(detail.elements).toHaveLength(2);
    expect(detail.elements.find((e) => e.dxfHandle === 'A1')!.selection!.unitPriceSnapshot).toBe('12000000.00');
    expect(detail.provisionalTotal).toBe('12000000.00');
    expect(detail.unchosenCount).toBe(1);
    expect(detail.floors).toHaveLength(1);
  });

  it('UT_ViewCompareVersions UTCID02 - so sánh v1 với v2 → trả món thêm, xóa, dời, đổi mẫu', async () => {
    const h = await createDesignsHarness();
    const v1 = h.addVersion({ status: 'SUPERSEDED' });
    const v2 = h.addVersion({ revisionType: 'MINOR' });
    h.addElement(v1, { dxfHandle: 'KEEP' });
    h.addElement(v1, { dxfHandle: 'GONE' });
    h.addElement(v1, { dxfHandle: 'MOVE', position: { x: 1, y: 1, rotation_deg: 0 } });
    h.addElement(v1, { dxfHandle: 'SWAP', blockName: 'SOFA-01' });
    h.addElement(v2, { dxfHandle: 'KEEP' });
    h.addElement(v2, { dxfHandle: 'NEW' });
    h.addElement(v2, { dxfHandle: 'MOVE', position: { x: 3, y: 2, rotation_deg: 0 } });
    h.addElement(v2, { dxfHandle: 'SWAP', blockName: 'SOFA-02' });

    const cmp = await h.designProducts.compare(v1.id, v2.id, h.asLead);

    expect(cmp.elements.added.map((e) => e.dxfHandle)).toEqual(['NEW']);
    expect(cmp.elements.removed.map((e) => e.dxfHandle)).toEqual(['GONE']);
    expect(cmp.elements.moved.map((m) => m.to.dxfHandle)).toEqual(['MOVE']);
    expect(cmp.elements.replaced.map((m) => [m.from.blockName, m.to.blockName])).toEqual([['SOFA-01', 'SOFA-02']]);
    expect(cmp.totals).toBeNull(); // LAYOUT_2D không có tổng tiền
  });

  it('UT_ViewCompareVersions UTCID03 - so với version của dự án khác → bị chặn (NotFoundError PROJECT_NOT_FOUND với người ngoài dự án; BusinessRuleError VERSION_NOT_COMPARABLE khi khác giai đoạn)', async () => {
    const h = await createDesignsHarness();
    const mine = h.addVersion();
    const foreign = h.addVersion({ projectId: uuid() });

    const error = await caught(h.designProducts.compare(mine.id, foreign.id, h.asLead));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('PROJECT_NOT_FOUND');

    // Cùng dự án nhưng khác giai đoạn → VERSION_NOT_COMPARABLE.
    const render = h.addVersion({ versionType: 'RENDER_3D' });
    const notComparable = await caught(h.designProducts.compare(mine.id, render.id, h.asLead));
    expect(notComparable).toBeInstanceOf(BusinessRuleError);
    expect(notComparable.code).toBe('VERSION_NOT_COMPARABLE');
  });

  it('UT_ViewCompareVersions UTCID04 - designer được giao tải DXF → trả file', async () => {
    const h = await createDesignsHarness();
    const v = h.addVersion();
    h.addDrawingAsset(v, h.floors[0], 'DXF-CONTENT');

    const file = await h.designs.downloadFile(v.id, h.asLead);

    expect(file.data.toString()).toBe('DXF-CONTENT');
    expect(file.fileName).toMatch(/\.dxf$/);
  });

  it('UT_ViewCompareVersions UTCID05 - customer tải DXF trước khi bàn giao → ForbiddenError DOWNLOAD_FORBIDDEN', async () => {
    const h = await createDesignsHarness();
    const v = h.addVersion();
    h.addDrawingAsset(v);

    const error = await caught(h.designs.downloadFile(v.id, h.asCustomer));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('DOWNLOAD_FORBIDDEN');
    expect(error.details).toMatchObject({ reason: 'NOT_APPROVED' });
  });
});
