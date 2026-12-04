import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BadRequestError,
  BusinessRuleError,
  ConflictError,
  NotFoundError,
} from '../../../src/common/errors/index.js';
import {
  CatalogService,
  MAX_CATEGORY_MODEL_BYTES,
} from '../../../src/modules/catalog/catalog.service.js';
import { ProductCategory } from '../../../src/modules/catalog/entities/product-category.entity.js';
import { ProductCategoriesRepository } from '../../../src/modules/catalog/product-categories.repository.js';
import { UsersService } from '../../../src/modules/users/users.service.js';
import {
  build,
  caught,
  fakeUnitOfWork,
  glbFile,
  InMemoryFileStorage,
  mockOf,
  pngFile,
  uuid,
} from '../../helpers/index.js';

const makeCategory = (overrides: Partial<ProductCategory> = {}) =>
  build(ProductCategory, {
    id: uuid(),
    parentId: null,
    code: 'SOFA',
    name: 'Sofa',
    isActive: true,
    defaultModelUrl: null,
    costCategory: 'FURNITURE',
    ...overrides,
  });

describe('UT_ProductCategories', () => {
  let repo: ReturnType<typeof mockOf<ProductCategoriesRepository>>;
  let storage: InMemoryFileStorage;
  let service: CatalogService;

  beforeEach(() => {
    repo = mockOf(ProductCategoriesRepository);
    repo.save.mockImplementation((c) => Promise.resolve(c));
    storage = new InMemoryFileStorage();
    service = new CatalogService(
      repo,
      mockOf(UsersService),
      fakeUnitOfWork(),
      storage,
    );
  });

  it('UT_ProductCategories UTCID01 - Admin tạo danh mục mã chưa có, danh mục cha hợp lệ → lưu ACTIVE', async () => {
    const parent = makeCategory({ code: 'FURNITURE' });
    repo.findById.mockResolvedValue(parent);
    repo.createIfCodeAvailable.mockImplementation((input) =>
      Promise.resolve(makeCategory(input)),
    );

    const created = await service.createCategory({
      parentId: parent.id,
      code: 'SOFA_L',
      name: 'Sofa góc L',
      isActive: true,
      defaultModelUrl: null,
      costCategory: 'FURNITURE',
    });

    expect(created).toMatchObject({
      code: 'SOFA_L',
      parentId: parent.id,
      isActive: true,
    });
    expect(repo.findById).toHaveBeenCalledWith(parent.id);
    expect(repo.createIfCodeAvailable).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SOFA_L', isActive: true }),
    );
  });

  it('UT_ProductCategories UTCID02 - mã danh mục đã tồn tại → ConflictError CATEGORY_CODE_EXISTS', async () => {
    repo.createIfCodeAvailable.mockResolvedValue(null);
    const error = await caught(
      service.createCategory({
        parentId: null,
        code: 'SOFA',
        name: 'Sofa',
        isActive: true,
        defaultModelUrl: null,
        costCategory: null,
      }),
    );
    expect(error).toBeInstanceOf(ConflictError);
    expect(error.code).toBe('CATEGORY_CODE_EXISTS');
  });

  it('UT_ProductCategories UTCID03 - danh mục cha không tồn tại → NotFoundError CATEGORY_NOT_FOUND', async () => {
    repo.findById.mockResolvedValue(null);
    const error = await caught(
      service.createCategory({
        parentId: uuid(),
        code: 'X',
        name: 'X',
        isActive: true,
        defaultModelUrl: null,
        costCategory: null,
      }),
    );
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('CATEGORY_NOT_FOUND');
    expect(repo.createIfCodeAvailable).not.toHaveBeenCalled();
  });

  it('UT_ProductCategories UTCID04 - upload model .glb trong giới hạn → lưu file, ghi khóa model', async () => {
    const category = makeCategory();
    repo.findById.mockResolvedValue(category);
    repo.findByIdForUpdate.mockResolvedValue(category);

    const result = await service.uploadDefaultModel(category.id, glbFile(1024));

    const keys = storage.keys();
    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(
      new RegExp(`^catalog/categories/${category.id}/.+\\.glb$`),
    );
    expect(storage.files.get(keys[0])!.contentType).toBe('model/gltf-binary');
    expect(result.defaultModelUrl).toBe(keys[0]);
    expect(repo.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: category.id, defaultModelUrl: keys[0] }),
    );
    // Biên: đúng 50 MB vẫn hợp lệ.
    await expect(
      service.uploadDefaultModel(category.id, glbFile(MAX_CATEGORY_MODEL_BYTES)),
    ).resolves.toBeDefined();
  });

  it('UT_ProductCategories UTCID05 - upload file không phải .glb → BusinessRuleError (code thật INVALID_MODEL_FILE)', async () => {
    const category = makeCategory();
    repo.findById.mockResolvedValue(category);
    const error = await caught(
      service.uploadDefaultModel(category.id, pngFile(1024, 'model.glb')),
    );
    expect(error).toBeInstanceOf(BusinessRuleError);
    // Excel ghi INVALID_FILE_TYPE; code thật INVALID_MODEL_FILE.
    expect(error.code).toBe('INVALID_MODEL_FILE');
    expect(storage.keys()).toHaveLength(0);
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('UT_ProductCategories UTCID06 - người dùng không phải Admin xem danh mục → chỉ danh mục ACTIVE', async () => {
    const active = makeCategory({ code: 'SOFA' });
    const hidden = makeCategory({ code: 'OLD', isActive: false });
    repo.findAll.mockImplementation((isActive) =>
      Promise.resolve(
        [active, hidden].filter(
          (c) => isActive === undefined || c.isActive === isActive,
        ),
      ),
    );
    const list = await service.listActiveCategories();
    expect(repo.findAll).toHaveBeenCalledWith(true);
    expect(list.map((c) => c.code)).toEqual(['SOFA']);
  });

  // ---------- UTCID bổ sung (tăng coverage) ----------

  it('UT_ProductCategories UTCID07 - Admin tìm danh mục / xem một danh mục; id sai → NotFoundError CATEGORY_NOT_FOUND', async () => {
    const sofa = makeCategory();
    repo.search.mockResolvedValue({ items: [sofa], total: 1, page: 1, limit: 20 });
    repo.findById.mockImplementation((id) => Promise.resolve(id === sofa.id ? sofa : null));

    const page = await service.searchCategories({ keyword: 'so' } as never, { page: 1, limit: 20 });
    expect(page.items).toEqual([sofa]);
    expect(repo.search).toHaveBeenCalledWith({ keyword: 'so' }, { page: 1, limit: 20 });
    expect(await service.getCategory(sofa.id)).toBe(sofa);
    const error = await caught(service.getCategory(uuid()));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('CATEGORY_NOT_FOUND');
  });

  it('UT_ProductCategories UTCID08 - Admin sửa tên, ẩn danh mục, đổi danh mục cha hợp lệ → lưu thay đổi', async () => {
    const parent = makeCategory({ code: 'FURNITURE' });
    const sofa = makeCategory();
    const byId = new Map([parent, sofa].map((c) => [c.id, c]));
    repo.findById.mockImplementation((id) => Promise.resolve(byId.get(id) ?? null));
    repo.findSelfAndAncestorIds.mockResolvedValue([parent.id]);

    const updated = await service.updateCategory(sofa.id, { name: 'Sofa phòng khách', isActive: false, parentId: parent.id });

    expect(updated).toMatchObject({ name: 'Sofa phòng khách', isActive: false, parentId: parent.id, code: 'SOFA' });
    expect(repo.save).toHaveBeenCalledWith(sofa);
    // Bỏ danh mục cha (null) → không kiểm tra vòng.
    await service.updateCategory(sofa.id, { parentId: null });
    expect(sofa.parentId).toBeNull();
    expect(repo.findSelfAndAncestorIds).toHaveBeenCalledTimes(1);
  });

  it('UT_ProductCategories UTCID09 - đặt danh mục cha là chính nó / danh mục con → BusinessRuleError CATEGORY_CYCLE', async () => {
    const sofa = makeCategory();
    const child = makeCategory({ code: 'SOFA_L', parentId: sofa.id });
    const byId = new Map([sofa, child].map((c) => [c.id, c]));
    repo.findById.mockImplementation((id) => Promise.resolve(byId.get(id) ?? null));
    repo.findSelfAndAncestorIds.mockResolvedValue([child.id, sofa.id]);

    const error = await caught(service.updateCategory(sofa.id, { parentId: child.id }));

    expect(error).toBeInstanceOf(BusinessRuleError);
    expect(error.code).toBe('CATEGORY_CYCLE');
    expect(sofa.parentId).toBeNull();
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('UT_ProductCategories UTCID10 - PATCH defaultModelUrl kiểu cũ: đường dẫn model của danh mục khác → BadRequestError INVALID_DEFAULT_MODEL_URL; của chính nó / đã có model upload → bỏ qua', async () => {
    const sofa = makeCategory({ defaultModelUrl: null });
    repo.findById.mockResolvedValue(sofa);

    const other = await caught(service.updateCategory(sofa.id, { defaultModelUrl: `/product-categories/${uuid()}/model-3d` }));
    expect(other).toBeInstanceOf(BadRequestError);
    expect(other.code).toBe('INVALID_DEFAULT_MODEL_URL');

    await service.updateCategory(sofa.id, { defaultModelUrl: `/product-categories/${sofa.id}/model-3d` });
    expect(sofa.defaultModelUrl).toBeNull();
    await service.updateCategory(sofa.id, { defaultModelUrl: '/models/sofa.glb' });
    expect(sofa.defaultModelUrl).toBe('/models/sofa.glb'); // đường dẫn tạm: ghi như cũ

    sofa.defaultModelUrl = 'catalog/categories/x/abc.glb'; // đã có model upload
    await service.updateCategory(sofa.id, { defaultModelUrl: '/models/other.glb' });
    expect(sofa.defaultModelUrl).toBe('catalog/categories/x/abc.glb');
  });

  it('UT_ProductCategories UTCID11 - Admin gỡ model mẫu đã upload → default_model_url = null, xóa file sau commit', async () => {
    const key = `catalog/categories/${uuid()}/old.glb`;
    await storage.save(key, Buffer.from('glb'), 'model/gltf-binary');
    const sofa = makeCategory({ defaultModelUrl: key });
    repo.findByIdForUpdate.mockResolvedValue(sofa);

    await service.removeDefaultModel(sofa.id);

    expect(sofa.defaultModelUrl).toBeNull();
    expect(storage.has(key)).toBe(false);
    // Đường dẫn tạm: gỡ khỏi DB nhưng không xóa file nào.
    const placeholder = makeCategory({ defaultModelUrl: '/models/sofa.glb' });
    repo.findByIdForUpdate.mockResolvedValue(placeholder);
    const del = vi.spyOn(storage, 'delete');
    await service.removeDefaultModel(placeholder.id);
    expect(placeholder.defaultModelUrl).toBeNull();
    expect(del).not.toHaveBeenCalled();
  });

  it('UT_ProductCategories UTCID12 - tải model mẫu: trả file .glb kèm ETag; If-None-Match khớp → 304 (data null)', async () => {
    const key = `catalog/categories/${uuid()}/1234abcd.glb`;
    await storage.save(key, Buffer.from('GLB-DATA'), 'model/gltf-binary');
    const sofa = makeCategory({ defaultModelUrl: key });
    repo.findById.mockResolvedValue(sofa);

    const file = await service.downloadDefaultModel(sofa.id);
    expect(file).toMatchObject({ contentType: 'model/gltf-binary', fileName: 'sofa-model-3d.glb', etag: '"1234abcd"' });
    expect(file.data!.toString()).toBe('GLB-DATA');

    const cached = await service.downloadDefaultModel(sofa.id, 'W/"x", "1234abcd"');
    expect(cached.data).toBeNull();
  });

  it('UT_ProductCategories UTCID13 - tải model khi chưa upload (hoặc chỉ có đường dẫn tạm / file mất) → NotFoundError CATEGORY_MODEL_NOT_FOUND', async () => {
    const none = makeCategory({ defaultModelUrl: null });
    repo.findById.mockResolvedValue(none);
    expect((await caught(service.downloadDefaultModel(none.id))).code).toBe('CATEGORY_MODEL_NOT_FOUND');

    repo.findById.mockResolvedValue(makeCategory({ defaultModelUrl: '/models/sofa.glb' }));
    expect((await caught(service.downloadDefaultModel(uuid()))).code).toBe('CATEGORY_MODEL_NOT_FOUND');

    repo.findById.mockResolvedValue(makeCategory({ defaultModelUrl: 'catalog/categories/x/missing.glb' }));
    const lost = await caught(service.downloadDefaultModel(uuid()));
    expect(lost).toBeInstanceOf(NotFoundError);
    expect(lost.code).toBe('CATEGORY_MODEL_NOT_FOUND');
  });

  it('UT_ProductCategories UTCID14 - tra id danh mục ACTIVE theo mã block (module designs) → map code → id', async () => {
    const sofa = makeCategory();
    repo.findActiveByCodes.mockResolvedValue([sofa]);

    const map = await service.findActiveCategoryIdsByCodes(['SOFA', 'UNKNOWN']);

    expect([...map.entries()]).toEqual([['SOFA', sofa.id]]);
  });
});
