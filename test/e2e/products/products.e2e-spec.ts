import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import {
  approveVersion,
  as,
  categoryIds,
  createProduct,
  getContract,
  listOf,
  milestoneOf,
  payMilestone,
  projectInProductSelection,
  seedProductsFor,
  selectAllProducts,
  st,
  stageVersions,
  versionDetail,
} from '../../helpers/e2e/flows.js';

/** FE-10: sản phẩm của Supplier; FE-11: chọn sản phẩm thật cho món trong bản RENDER_3D. */
describe('Products & Product selection API (FE-10, FE-11)', () => {
  let ctx: E2eContext;
  let cats: Map<string, string>;

  beforeAll(async () => {
    ctx = await createE2eApp();
    cats = await categoryIds(ctx);
  });
  afterAll(async () => {
    await ctx?.close();
  });

  const sofa = () => cats.get('SOFA') as string;

  // ---------------- FE-10 ----------------

  it('IT-FE10-01 - Supplier tạo sản phẩm → 201 ACTIVE, hệ thống tự sinh block_code theo danh mục', async () => {
    const p = await createProduct(ctx, sofa(), { name: 'Sofa băng 3 chỗ', price: '18500000' });
    expect(p.blockCode).toMatch(/^SOFA-\d{4}$/);
    const detail = await ctx.http().get(`/products/${p.id}`).set(await as(ctx, 'DESIGNER')).expect(st(200));
    expect(detail.body).toMatchObject({ name: 'Sofa băng 3 chỗ', status: 'ACTIVE' });
  });

  it('IT-FE10-02 - tạo sản phẩm trùng SKU của cùng Supplier → 409 PRODUCT_SKU_EXISTS', async () => {
    await createProduct(ctx, sofa(), { sku: 'SKU-DUP-01' });
    const res = await ctx
      .http()
      .post('/products')
      .set(await as(ctx, 'SUPPLIER'))
      .send({ categoryId: sofa(), sku: 'SKU-DUP-01', name: 'Trùng', unit: 'PIECE', price: '1000000', stockStatus: 'IN_STOCK' })
      .expect(st(409));
    expect(res.body.code).toBe('PRODUCT_SKU_EXISTS');
  });

  it('IT-FE10-03 - tạo sản phẩm trong danh mục đã tắt → 422 CATEGORY_INACTIVE', async () => {
    const off = await ctx
      .http()
      .post('/admin/product-categories')
      .set(await as(ctx, 'ADMIN'))
      .send({ code: 'E2E_OFF_CAT', name: 'Danh mục tắt', isActive: false })
      .expect(st(201));
    const res = await ctx
      .http()
      .post('/products')
      .set(await as(ctx, 'SUPPLIER'))
      .send({ categoryId: off.body.id, sku: 'SKU-OFF', name: 'X', unit: 'PIECE', price: '1000000', stockStatus: 'IN_STOCK' })
      .expect(st(422));
    expect(res.body.code).toBe('CATEGORY_INACTIVE');
  });

  it('IT-FE10-04 - Designer lọc sản phẩm theo danh mục + khoảng giá → 200 đúng kết quả; minPrice > maxPrice → 422 INVALID_PRICE_RANGE', async () => {
    const cheap = await createProduct(ctx, sofa(), { price: '5000000' });
    const pricey = await createProduct(ctx, sofa(), { price: '50000000' });
    const designer = await as(ctx, 'DESIGNER');
    const res = await ctx
      .http()
      .get('/products')
      .query({ categoryId: sofa(), minPrice: '1000000', maxPrice: '10000000', limit: 100 })
      .set(designer)
      .expect(st(200));
    const ids = listOf<{ id: string }>(res.body).map((p) => p.id);
    expect(ids).toContain(cheap.id);
    expect(ids).not.toContain(pricey.id);
    const bad = await ctx
      .http()
      .get('/products')
      .query({ minPrice: '10000000', maxPrice: '1000000' })
      .set(designer)
      .expect(st(422));
    expect(bad.body.code).toBe('INVALID_PRICE_RANGE');
  });

  it('IT-FE10-05 - Supplier ngừng bán (INACTIVE) → Designer không còn thấy; Customer gọi API sản phẩm → 403', async () => {
    const p = await createProduct(ctx, sofa());
    await ctx.http().patch(`/products/${p.id}`).set(await as(ctx, 'SUPPLIER')).send({ status: 'INACTIVE' }).expect(st(200));
    const res = await ctx
      .http()
      .get('/products')
      .query({ categoryId: sofa(), limit: 100 })
      .set(await as(ctx, 'DESIGNER'))
      .expect(st(200));
    expect(listOf<{ id: string }>(res.body).map((x) => x.id)).not.toContain(p.id);
    await ctx.http().get('/products').set(await as(ctx, 'CUSTOMER')).expect(st(403));
  });

  // ---------------- FE-11 ----------------

  /** Dự án PRODUCT_SELECTION, đã trả đợt mặt bằng, mỗi danh mục có 1 sản phẩm. */
  async function selectionReady(payLayout = true) {
    const base = await projectInProductSelection(ctx);
    if (payLayout) {
      await payMilestone(ctx, milestoneOf(await getContract(ctx, base.project.id), 'LAYOUT_2D').id);
    }
    const products = await seedProductsFor(ctx, base.categoryCodes);
    const [render] = await stageVersions(ctx, base.project.id, 'RENDER_3D');
    const detail = await versionDetail(ctx, render.id);
    return { ...base, products, render, elements: detail.elements };
  }

  it('IT-FE11-01 - xem phương án sản phẩm cho một món → 200, chỉ gồm sản phẩm cùng danh mục', async () => {
    const { elements, products } = await selectionReady();
    const sofaEl = elements.find((e) => e.category?.code === 'SOFA')!;
    const res = await ctx
      .http()
      .get(`/design-elements/${sofaEl.id}/product-options`)
      .set(await as(ctx, 'DESIGNER'))
      .expect(st(200));
    const ids = listOf<{ id?: string; product?: { id: string } }>(res.body).map((o) => o.product?.id ?? o.id);
    expect(ids).toContain(products.SOFA);
    expect(ids).not.toContain(products.BED);
  });

  it('IT-FE11-02 - Lead chọn sản phẩm cho món → 201 bản RENDER_3D mới, món CHOSEN kèm giá chụp lại', async () => {
    const { elements, products, render } = await selectionReady();
    const sofaEl = elements.find((e) => e.category?.code === 'SOFA')!;
    const res = await ctx
      .http()
      .post(`/design-versions/${render.id}/edits`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ title: 'Chọn sofa', selections: [{ elementId: sofaEl.id, productId: products.SOFA }] })
      .expect(st(201));
    expect(res.body.versionNo).toBe(2);
    const v2 = await versionDetail(ctx, res.body.id);
    const chosen = v2.elements.filter((e) => e.choice === 'CHOSEN');
    expect(chosen).toHaveLength(1);
    expect(JSON.stringify(chosen[0])).toContain(products.SOFA);
  });

  it('IT-FE11-03 - chọn sản phẩm khác danh mục cho món → 422 PRODUCT_CATEGORY_MISMATCH', async () => {
    const { elements, products, render } = await selectionReady();
    const sofaEl = elements.find((e) => e.category?.code === 'SOFA')!;
    const res = await ctx
      .http()
      .post(`/design-versions/${render.id}/edits`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ title: 'Chọn sai', selections: [{ elementId: sofaEl.id, productId: products.BED }] })
      .expect(st(422));
    expect(res.body.code).toBe('PRODUCT_CATEGORY_MISMATCH');
  });

  it('IT-FE11-04 - lưu bản chọn sản phẩm khi khách chưa trả đợt mặt bằng → 422 PREVIOUS_MILESTONE_UNPAID', async () => {
    const { elements, products, render } = await selectionReady(false);
    const sofaEl = elements.find((e) => e.category?.code === 'SOFA')!;
    const res = await ctx
      .http()
      .post(`/design-versions/${render.id}/edits`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ title: 'Chọn sofa', selections: [{ elementId: sofaEl.id, productId: products.SOFA }] })
      .expect(st(422));
    expect(res.body.code).toBe('PREVIOUS_MILESTONE_UNPAID');
  });

  it('IT-FE11-05 - duyệt bản còn món chưa chọn → 422 PRODUCTS_NOT_CHOSEN; chọn đủ rồi duyệt → 200, dự án QUOTING', async () => {
    const { project, elements, products, render } = await selectionReady();
    const sofaEl = elements.find((e) => e.category?.code === 'SOFA')!;
    const partial = await ctx
      .http()
      .post(`/design-versions/${render.id}/edits`)
      .set(await as(ctx, 'DESIGNER'))
      .send({ title: 'Chọn một phần', selections: [{ elementId: sofaEl.id, productId: products.SOFA }] })
      .expect(st(201));
    const blocked = await ctx
      .http()
      .post(`/design-versions/${partial.body.id}/approval`)
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(422));
    expect(blocked.body.code).toBe('PRODUCTS_NOT_CHOSEN');
    const full = await selectAllProducts(ctx, partial.body.id, products, 'MINOR');
    await approveVersion(ctx, full.id);
    const p = await ctx.http().get(`/projects/${project.id}`).set(await as(ctx, 'STAFF')).expect(st(200));
    expect(p.body.status).toBe('QUOTING');
  });
});
