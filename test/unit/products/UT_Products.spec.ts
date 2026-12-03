import { describe, expect, it } from 'vitest';
import {
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import { DesignStyle } from '../../../src/modules/design-styles/entities/design-style.entity.js';
import { CreateProductDto } from '../../../src/modules/products/dto/products.dto.js';
import { PRODUCT_CHANGED_EVENT } from '../../../src/modules/products/entities/product.entity.js';
import {
  build,
  caught,
  caughtSync,
  invalidFields,
  makeAuthUser,
  uuid,
  validateBody,
} from '../../helpers/index.js';
import { createProductsHarness } from './products-harness.js';

const body = (price: unknown) => ({
  categoryId: uuid(),
  sku: 'SOFA-JP-001',
  name: 'Sofa gỗ sồi Japandi',
  unit: 'PIECE',
  price,
  stockStatus: 'IN_STOCK',
});

describe('UT_Products', () => {
  it('UT_Products UTCID01 - Supplier, danh mục ACTIVE, giá > 0 → lưu sản phẩm; block_code duy nhất tự sinh', async () => {
    const h = createProductsHarness();
    const sofa = h.addCategory({ code: 'SOFA' });
    h.addProduct({ categoryId: sofa.id, blockCode: 'SOFA-0007', sku: 'OLD-1' });
    const changed: unknown[] = [];
    h.events.on(PRODUCT_CHANGED_EVENT, (e) => changed.push(e));

    const product = await h.service.create(h.asSupplier, h.input(sofa.id));

    expect(product).toMatchObject({
      supplierId: h.supplier.id,
      categoryId: sofa.id,
      blockCode: 'SOFA-0008',
      price: '15900000.00',
      priceUpdatedAt: h.clock.now(),
    });
    const second = await h.service.create(h.asSupplier, h.input(sofa.id, { sku: 'SOFA-JP-002' }));
    expect(second.blockCode).toBe('SOFA-0009');
    expect(changed).toEqual([{ productId: product.id }, { productId: second.id }]);
  });

  it('UT_Products UTCID02 - giá = 0 → bị chặn 400 (ValidationPipe, field price)', async () => {
    const result = await validateBody(CreateProductDto, body('0'));
    expect(result.ok).toBe(false);
    expect(invalidFields(result)).toEqual(['price']);
    const numeric = await validateBody(CreateProductDto, body(0));
    expect(invalidFields(numeric)).toEqual(['price']);
  });

  it('UT_Products UTCID03 - giá = 0.01 → lưu sản phẩm', async () => {
    const dto = await validateBody(CreateProductDto, body('0.01'));
    expect(dto.ok).toBe(true);

    const h = createProductsHarness();
    const cat = h.addCategory();
    const product = await h.service.create(h.asSupplier, h.input(cat.id, { price: '0.01' }));
    expect(product.price).toBe('0.01');
  });

  it('UT_Products UTCID04 - danh mục INACTIVE → BusinessRuleError CATEGORY_INACTIVE', async () => {
    const h = createProductsHarness();
    const hidden = h.addCategory({ isActive: false });
    const error = await caught(h.service.create(h.asSupplier, h.input(hidden.id)));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('CATEGORY_INACTIVE');
    expect(h.store.size).toBe(0);
  });

  it('UT_Products UTCID05 - Supplier sửa sản phẩm của supplier khác → bị chặn (code thật NotFoundError PRODUCT_NOT_FOUND, không phải Forbidden)', async () => {
    const h = createProductsHarness();
    const product = h.addProduct({ price: '1000000.00' });
    const error = await caught(h.service.update(product.id, h.asOtherSupplier, { price: '1.00' }));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('PRODUCT_NOT_FOUND');
    expect(product.price).toBe('1000000.00');
    expect(h.repo.saveIfSkuAvailable).not.toHaveBeenCalled();
  });

  it('UT_Products UTCID06 - tìm sản phẩm (Designer/Staff) → loại sản phẩm INACTIVE (service bật visibleToBuyers; điều kiện status = ACTIVE nằm trong SQL repository)', async () => {
    const h = createProductsHarness();
    const active = h.addProduct({ status: 'ACTIVE' });
    h.addProduct({ status: 'INACTIVE' });
    // Giả lập điều kiện SQL của ProductsRepository.search khi visibleToBuyers = true.
    h.repo.search.mockImplementation((filter: { visibleToBuyers?: boolean }, page: { page: number; limit: number }) => {
      const items = [...h.store.values()].filter((p) => !filter.visibleToBuyers || p.status === 'ACTIVE');
      return Promise.resolve({ items, total: items.length, ...page });
    });

    const designer = makeAuthUser('DESIGNER');
    const result = await h.service.search(designer, { page: 1, limit: 20 });

    expect(h.repo.search).toHaveBeenCalledWith(
      expect.objectContaining({ visibleToBuyers: true }),
      { page: 1, limit: 20 },
    );
    expect(result.items.map((p) => p.id)).toEqual([active.id]);
    // Supplier xem của mình (mọi status): không lọc theo người mua.
    await h.service.search(h.asSupplier, { page: 1, limit: 20 });
    expect(h.repo.search).toHaveBeenLastCalledWith(
      expect.objectContaining({ visibleToBuyers: false, supplierId: h.supplier.id }),
      { page: 1, limit: 20 },
    );
  });

  // ---------- UTCID bổ sung (tăng coverage) ----------

  it('UT_Products UTCID07 - tìm sản phẩm với minPrice > maxPrice → BusinessRuleError INVALID_PRICE_RANGE', async () => {
    const h = createProductsHarness();
    // search ném lỗi đồng bộ (không phải promise reject); controller await vẫn trả 422.
    const error = caughtSync(() =>
      h.service.search(makeAuthUser('DESIGNER'), { page: 1, limit: 20, minPrice: '500000', maxPrice: '100000' } as never),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('INVALID_PRICE_RANGE');
    expect(h.repo.search).not.toHaveBeenCalled();
  });

  it('UT_Products UTCID08 - xem chi tiết: Designer thấy sản phẩm ACTIVE của supplier đang hợp tác; Admin thấy mọi sản phẩm; Supplier thấy của mình', async () => {
    const h = createProductsHarness();
    const product = h.addProduct({ status: 'ACTIVE', supplier: h.supplier.supplierProfile! });
    const inactive = h.addProduct({ status: 'INACTIVE' });

    expect((await h.service.getProduct(product.id, makeAuthUser('DESIGNER'))).id).toBe(product.id);
    expect((await h.service.getProduct(inactive.id, makeAuthUser('ADMIN'))).id).toBe(inactive.id);
    expect((await h.service.getProduct(inactive.id, h.asSupplier)).id).toBe(inactive.id);
  });

  it('UT_Products UTCID09 - xem chi tiết sản phẩm không được phép (Staff xem INACTIVE, Supplier khác, Customer) → NotFoundError PRODUCT_NOT_FOUND', async () => {
    const h = createProductsHarness();
    const inactive = h.addProduct({ status: 'INACTIVE', supplier: h.supplier.supplierProfile! });

    for (const actor of [makeAuthUser('STAFF'), h.asOtherSupplier, makeAuthUser('CUSTOMER')]) {
      const error = await caught(h.service.getProduct(inactive.id, actor));
      expect(error).toBeInstanceOf(NotFoundError);
      expect(error.code).toBe('PRODUCT_NOT_FOUND');
    }
  });

  it('UT_Products UTCID10 - Supplier sửa giá, danh mục, phong cách sản phẩm của mình → lưu; price_updated_at cập nhật; phát event đổi sản phẩm', async () => {
    const h = createProductsHarness();
    const oldCat = h.addCategory();
    const newCat = h.addCategory({ code: 'TABLE', name: 'Bàn' });
    const style = build(DesignStyle, { id: uuid(), isActive: true });
    h.styles.findByIds.mockResolvedValue([style]);
    const product = h.addProduct({ categoryId: oldCat.id, price: '1000000.00', priceUpdatedAt: null });
    const seen: unknown[] = [];
    h.events.on(PRODUCT_CHANGED_EVENT, (e: unknown) => seen.push(e));
    h.clock.advanceDays(1);

    const updated = await h.service.update(product.id, h.asSupplier, {
      price: '1200000.50',
      categoryId: newCat.id,
      styleIds: [style.id],
      name: 'Sofa mới',
    });

    expect(updated).toMatchObject({ price: '1200000.50', categoryId: newCat.id, name: 'Sofa mới' });
    expect(updated.priceUpdatedAt).toEqual(h.clock.now());
    expect(h.repo.saveIfSkuAvailable).toHaveBeenLastCalledWith(product, [style.id]);
    expect(seen).toEqual([{ productId: product.id }]);

    // Giá không đổi → không cập nhật mốc; không gửi styleIds → không đụng product_styles.
    h.clock.advanceDays(1);
    await h.service.update(product.id, h.asSupplier, { price: '1200000.50' });
    expect(product.priceUpdatedAt).not.toEqual(h.clock.now());
    expect(h.repo.saveIfSkuAvailable).toHaveBeenLastCalledWith(product, undefined);
  });

  it('UT_Products UTCID11 - đổi SKU trùng sản phẩm khác của mình → ConflictError PRODUCT_SKU_EXISTS', async () => {
    const h = createProductsHarness();
    h.addProduct({ sku: 'SOFA-01' });
    const product = h.addProduct({ sku: 'SOFA-02' });

    const error = await caught(h.service.update(product.id, h.asSupplier, { sku: 'SOFA-01' }));

    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('PRODUCT_SKU_EXISTS');
    expect(error.details).toEqual({ sku: 'SOFA-01' });
  });

  it('UT_Products UTCID12 - phong cách không tồn tại / đang ẩn → NotFoundError DESIGN_STYLE_NOT_FOUND / BusinessRuleError DESIGN_STYLE_INACTIVE', async () => {
    const h = createProductsHarness();
    const cat = h.addCategory();
    const hidden = build(DesignStyle, { id: uuid(), isActive: false });
    const missingId = uuid();

    h.styles.findByIds.mockResolvedValue([]);
    const missing = await caught(h.service.create(h.asSupplier, h.input(cat.id, { styleIds: [missingId] })));
    expect(missing).toBeInstanceOf(NotFoundError);
    expect(missing.code).toBe('DESIGN_STYLE_NOT_FOUND');
    expect(missing.details).toEqual({ styleIds: [missingId] });

    h.styles.findByIds.mockResolvedValue([hidden]);
    const inactive = await caught(h.service.create(h.asSupplier, h.input(cat.id, { styleIds: [hidden.id] })));
    expect(inactive).toBeInstanceOf(BusinessRuleError);
    expect(inactive.code).toBe('DESIGN_STYLE_INACTIVE');
    expect(h.store.size).toBe(0);
  });

  it('UT_Products UTCID13 - Supplier không có hồ sơ / ngừng hợp tác tạo sản phẩm → ForbiddenError SUPPLIER_PROFILE_MISSING / BusinessRuleError SUPPLIER_NOT_ACTIVE', async () => {
    const h = createProductsHarness();
    const cat = h.addCategory();

    h.supplier.supplierProfile!.partnershipStatus = 'SUSPENDED' as never;
    const suspended = await caught(h.service.create(h.asSupplier, h.input(cat.id)));
    expect(suspended).toBeInstanceOf(BusinessRuleError);
    expect(suspended.code).toBe('SUPPLIER_NOT_ACTIVE');

    h.supplier.supplierProfile = null;
    const missing = await caught(h.service.create(h.asSupplier, h.input(cat.id)));
    expect(missing).toBeInstanceOf(ForbiddenError);
    expect(missing.code).toBe('SUPPLIER_PROFILE_MISSING');
    expect(h.store.size).toBe(0);
  });

  it('UT_Products UTCID14 - hàm dùng chung cho designs / ai (block_code → danh mục, sản phẩm chọn được, giá trung vị) → chuyển đúng tham số xuống repository', async () => {
    const h = createProductsHarness();
    const p = h.addProduct({ blockCode: 'SOFA-0001' });
    h.repo.findByBlockCodes.mockResolvedValue([p]);
    h.repo.findChoosableByCategory.mockResolvedValue({ items: [p], total: 1, page: 1, limit: 10 });
    h.repo.findByIdsWithSupplier.mockResolvedValue([p]);
    h.repo.findChoosable.mockResolvedValue([p]);
    h.repo.findChoosablePriceMedians.mockResolvedValue(new Map([[p.categoryId, '1000000.00']]));
    h.repo.findChoosableWithDetails.mockResolvedValue([p]);

    expect([...(await h.service.findCategoryIdsByBlockCodes(['SOFA-0001'])).entries()]).toEqual([['SOFA-0001', p.categoryId]]);
    expect((await h.service.searchChoosableByCategory(p.categoryId, { page: 1, limit: 10 })).items).toEqual([p]);
    expect(await h.service.findByIdsWithSupplier([p.id])).toEqual([p]);
    expect(await h.service.findChoosable({ blockCodes: ['SOFA-0001'] })).toEqual([p]);
    expect((await h.service.findChoosablePriceMedians([p.categoryId])).get(p.categoryId)).toBe('1000000.00');
    expect(await h.service.findChoosableWithDetails()).toEqual([p]);
    expect(h.repo.findChoosable).toHaveBeenCalledWith({ blockCodes: ['SOFA-0001'] });
  });
});
