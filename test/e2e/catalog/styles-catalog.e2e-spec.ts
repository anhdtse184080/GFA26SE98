import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2eApp, type E2eContext } from '../../helpers/e2e/app.js';
import { as, createProject, listOf, st } from '../../helpers/e2e/flows.js';

/** FE-02: phong cách thiết kế + danh mục sản phẩm. */
describe('Design styles & Catalog API (FE-02)', () => {
  let ctx: E2eContext;

  beforeAll(async () => {
    ctx = await createE2eApp();
  });
  afterAll(async () => {
    await ctx?.close();
  });

  it('IT-FE02-01 - người dùng đã đăng nhập xem danh sách phong cách → 200, có phong cách seed', async () => {
    const res = await ctx
      .http()
      .get('/design-styles')
      .set(await as(ctx, 'CUSTOMER'))
      .expect(st(200));
    const styles = listOf<{ id: string; code: string; name: string }>(res.body);
    expect(styles.length).toBeGreaterThan(0);
    expect(styles[0]).toMatchObject({ id: expect.any(String), code: expect.any(String) });
  });

  it('IT-FE02-02 - Admin tạo phong cách mới → 201; tạo trùng code → 409 DESIGN_STYLE_CODE_EXISTS', async () => {
    const admin = await as(ctx, 'ADMIN');
    const body = { code: 'E2E_WABI', name: 'Wabi-sabi E2E', description: 'Mộc mạc, tối giản' };
    const created = await ctx.http().post('/admin/design-styles').set(admin).send(body).expect(st(201));
    expect(created.body).toMatchObject({ code: 'E2E_WABI', isActive: true });
    const dup = await ctx.http().post('/admin/design-styles').set(admin).send(body).expect(st(409));
    expect(dup.body.code).toBe('DESIGN_STYLE_CODE_EXISTS');
  });

  it('IT-FE02-03 - phong cách bị tắt không dùng được khi tạo dự án → 422 DESIGN_STYLE_INACTIVE', async () => {
    const admin = await as(ctx, 'ADMIN');
    const style = await ctx
      .http()
      .post('/admin/design-styles')
      .set(admin)
      .send({ code: 'E2E_OFF', name: 'Phong cách tắt' })
      .expect(st(201));
    await ctx
      .http()
      .patch(`/admin/design-styles/${style.body.id}`)
      .set(admin)
      .send({ isActive: false })
      .expect(st(200));
    const res = await ctx
      .http()
      .post('/projects')
      .set(await as(ctx, 'STAFF'))
      .send({
        customerEmail: 'customer@e2e.test',
        title: 'Dự án phong cách tắt',
        budgetMin: '100000000',
        budgetMax: '200000000',
        preferredStyleId: style.body.id,
      })
      .expect(st(422));
    expect(res.body.code).toBe('DESIGN_STYLE_INACTIVE');
    // Đối chứng: phong cách đang bật thì tạo được.
    await createProject(ctx);
  });

  it('IT-FE02-04 - Admin tạo danh mục con → 201; trùng code → 409 CATEGORY_CODE_EXISTS', async () => {
    const admin = await as(ctx, 'ADMIN');
    const parent = await ctx
      .http()
      .post('/admin/product-categories')
      .set(admin)
      .send({ code: 'E2E_PARENT', name: 'Nhóm E2E', costCategory: 'FURNITURE' })
      .expect(st(201));
    const child = await ctx
      .http()
      .post('/admin/product-categories')
      .set(admin)
      .send({ code: 'E2E_CHILD', name: 'Con E2E', parentId: parent.body.id, costCategory: 'FURNITURE' })
      .expect(st(201));
    expect(child.body.parentId ?? child.body.parent?.id).toBe(parent.body.id);
    const dup = await ctx
      .http()
      .post('/admin/product-categories')
      .set(admin)
      .send({ code: 'E2E_CHILD', name: 'Trùng' })
      .expect(st(409));
    expect(dup.body.code).toBe('CATEGORY_CODE_EXISTS');
  });

  it('IT-FE02-05 - đặt danh mục cha là chính con của nó → 422 CATEGORY_CYCLE', async () => {
    const admin = await as(ctx, 'ADMIN');
    const a = await ctx
      .http()
      .post('/admin/product-categories')
      .set(admin)
      .send({ code: 'E2E_CYCLE_A', name: 'A' })
      .expect(st(201));
    const b = await ctx
      .http()
      .post('/admin/product-categories')
      .set(admin)
      .send({ code: 'E2E_CYCLE_B', name: 'B', parentId: a.body.id })
      .expect(st(201));
    const res = await ctx
      .http()
      .patch(`/admin/product-categories/${a.body.id}`)
      .set(admin)
      .send({ parentId: b.body.id })
      .expect(st(422));
    expect(res.body.code).toBe('CATEGORY_CYCLE');
  });

  it('IT-FE02-06 - danh mục đang dùng: Supplier chỉ thấy danh mục active; Customer bị chặn 403', async () => {
    const admin = await as(ctx, 'ADMIN');
    const hidden = await ctx
      .http()
      .post('/admin/product-categories')
      .set(admin)
      .send({ code: 'E2E_HIDDEN', name: 'Ẩn', isActive: false })
      .expect(st(201));
    const res = await ctx
      .http()
      .get('/product-categories')
      .set(await as(ctx, 'SUPPLIER'))
      .expect(st(200));
    const codes = listOf<{ id: string; code: string }>(res.body).map((c) => c.code);
    expect(codes).toContain('SOFA');
    expect(codes).not.toContain('E2E_HIDDEN');
    expect(hidden.body.isActive).toBe(false);
    await ctx.http().get('/product-categories').set(await as(ctx, 'CUSTOMER')).expect(st(403));
  });
});
