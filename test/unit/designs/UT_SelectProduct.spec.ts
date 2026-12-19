import { describe, expect, it } from 'vitest';
import { BusinessRuleError } from '../../../src/common/errors/index.js';
import type { SaveEditInput } from '../../../src/modules/designs/design-products.service.js';
import { caught, uuid } from '../../helpers/index.js';
import { createDesignsHarness } from './designs-harness.js';

async function setup() {
  const h = await createDesignsHarness({ projectStatus: 'PRODUCT_SELECTION' });
  h.milestone('LAYOUT_2D').status = 'PAID';
  const categoryId = uuid();
  const v1 = h.addVersion({ versionType: 'RENDER_3D', sourceType: 'EDIT' });
  const sofa = h.addElement(v1, { categoryId, dxfHandle: 'S1' });
  return { h, v1, sofa, categoryId };
}

const choose = (elementId: string, productId: string): SaveEditInput => ({
  title: 'Chọn đồ',
  description: null,
  revisionType: 'MINOR',
  selections: [{ elementId, productId }],
  overrides: [],
  chooseAllRemaining: false,
  addressedCommentIds: [],
  roomDraftIds: [],
  overBudgetReason: null,
});

describe('UT_SelectProduct', () => {
  it('UT_SelectProduct UTCID01 - danh mục món = danh mục sản phẩm, sản phẩm ACTIVE → lưu lựa chọn với đơn giá chụp từ sản phẩm', async () => {
    const { h, v1, sofa, categoryId } = await setup();
    const product = h.addProduct({ categoryId, blockCode: 'SOFA-A', price: '8500000.50' } as never);

    const saved = await h.designProducts.saveEdit(v1.id, h.asLead, choose(sofa.id, product.id));

    expect(saved.elements[0].selection).toMatchObject({
      productId: product.id,
      unitPriceSnapshot: '8500000.50',
      quantity: '1',
    });
    // Đổi giá sản phẩm sau đó không làm đổi snapshot.
    (product as { price: string }).price = '9999999.00';
    expect(saved.elements[0].selection!.unitPriceSnapshot).toBe('8500000.50');
  });

  it('UT_SelectProduct UTCID02 - sản phẩm khác danh mục → BusinessRuleError (code thật PRODUCT_CATEGORY_MISMATCH, Excel ghi CATEGORY_MISMATCH)', async () => {
    const { h, v1, sofa } = await setup();
    const bed = h.addProduct({ categoryId: uuid(), blockCode: 'BED-A' } as never);
    const error = await caught(h.designProducts.saveEdit(v1.id, h.asLead, choose(sofa.id, bed.id)));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('PRODUCT_CATEGORY_MISMATCH');
    expect(v1.status).toBe('SUBMITTED');
    expect(h.stageOf('RENDER_3D')).toHaveLength(1);
  });

  it('UT_SelectProduct UTCID03 - sản phẩm INACTIVE → BusinessRuleError PRODUCT_NOT_AVAILABLE', async () => {
    const { h, v1, sofa, categoryId } = await setup();
    const inactive = h.addProduct({ categoryId, blockCode: 'SOFA-OLD', status: 'INACTIVE' } as never);
    const error = await caught(h.designProducts.saveEdit(v1.id, h.asLead, choose(sofa.id, inactive.id)));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('PRODUCT_NOT_AVAILABLE');
  });

  it('UT_SelectProduct UTCID04 - lấy danh sách sản phẩm cho món → chỉ sản phẩm ACTIVE cùng danh mục (lọc ở SQL repository; unit test kiểm service truyền đúng danh mục và gói kết quả)', async () => {
    const { h, sofa, categoryId } = await setup();
    const a = h.addProduct({ categoryId, blockCode: 'A', price: '1000000.00' } as never);
    const b = h.addProduct({ categoryId, blockCode: 'B', price: '2000000.00' } as never);
    h.addProduct({ categoryId, blockCode: 'C', status: 'INACTIVE' } as never);
    h.addProduct({ categoryId: uuid(), blockCode: 'D' } as never);
    // Giả lập điều kiện SQL của ProductsRepository.findChoosableByCategory: ACTIVE + cùng danh mục, rẻ trước.
    h.products.searchChoosableByCategory.mockImplementation((cat, page) => {
      const items = [...h.productStore.values()]
        .filter((p) => p.status === 'ACTIVE' && p.categoryId === cat)
        .sort((x, y) => Number(x.price) - Number(y.price));
      return Promise.resolve({ items, page: page.page, limit: page.limit, total: items.length });
    });

    const options = await h.designProducts.productOptions(sofa.id, h.asLead, { page: 1, limit: 20 });

    expect(h.products.searchChoosableByCategory).toHaveBeenCalledWith(categoryId, { page: 1, limit: 20 });
    expect(options.items.map((o) => o.product.id)).toEqual([a.id, b.id]);
    expect(options.items.every((o) => o.current === false)).toBe(true);
    expect(options.elementId).toBe(sofa.id);
  });

  it('UT_SelectProduct UTCID05 - khách xem sản phẩm cho món khi đợt LAYOUT_2D còn INVOICED → BusinessRuleError PREVIOUS_MILESTONE_UNPAID', async () => {
    const { h, sofa, categoryId } = await setup();
    h.milestone('LAYOUT_2D').status = 'INVOICED';
    h.addProduct({ categoryId } as never);

    const error = await caught(h.designProducts.productOptions(sofa.id, h.asCustomer, { page: 1, limit: 20 }));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('PREVIOUS_MILESTONE_UNPAID');
    expect(h.products.searchChoosableByCategory).not.toHaveBeenCalled();
  });

  it('UT_SelectProduct UTCID06 - khách xem sản phẩm khi đợt LAYOUT_2D đã PAID → trả danh sách', async () => {
    const { h, sofa, categoryId } = await setup();
    const a = h.addProduct({ categoryId } as never);
    h.products.searchChoosableByCategory.mockResolvedValue({ items: [a], page: 1, limit: 20, total: 1 });

    const options = await h.designProducts.productOptions(sofa.id, h.asCustomer, { page: 1, limit: 20 });

    expect(options.items.map((o) => o.product.id)).toEqual([a.id]);
  });

  it('UT_SelectProduct UTCID07 - Designer / Staff xem sản phẩm khi đợt LAYOUT_2D chưa PAID → không bị chặn', async () => {
    const { h, sofa } = await setup();
    h.milestone('LAYOUT_2D').status = 'INVOICED';
    h.products.searchChoosableByCategory.mockResolvedValue({ items: [], page: 1, limit: 20, total: 0 });

    await expect(h.designProducts.productOptions(sofa.id, h.asLead, { page: 1, limit: 20 })).resolves.toBeDefined();
    await expect(h.designProducts.productOptions(sofa.id, h.asStaff, { page: 1, limit: 20 })).resolves.toBeDefined();
  });
});
