import { EventEmitter2 } from '@nestjs/event-emitter';
import { CatalogService } from '../../../src/modules/catalog/catalog.service.js';
import { ProductCategory } from '../../../src/modules/catalog/entities/product-category.entity.js';
import { ProductCategoriesRepository } from '../../../src/modules/catalog/product-categories.repository.js';
import { DesignStylesService } from '../../../src/modules/design-styles/design-styles.service.js';
import type { Product } from '../../../src/modules/products/entities/product.entity.js';
import { ProductsRepository } from '../../../src/modules/products/products.repository.js';
import {
  type CreateProductInput,
  ProductsService,
} from '../../../src/modules/products/products.service.js';
import type { User } from '../../../src/modules/users/entities/user.entity.js';
import { UsersService } from '../../../src/modules/users/users.service.js';
import {
  authOf,
  build,
  FakeClock,
  fakeUnitOfWork,
  InMemoryFileStorage,
  makeProduct,
  makeUser,
  mockOf,
  uuid,
} from '../../helpers/index.js';

/**
 * ProductsService + CatalogService thật; ProductsRepository / ProductCategoriesRepository là repo trong bộ nhớ (mock),
 * UsersService (hồ sơ supplier) và DesignStylesService là mock; FileStorage trong bộ nhớ.
 */
export function createProductsHarness() {
  const supplier = makeUser('SUPPLIER');
  const otherSupplier = makeUser('SUPPLIER');
  const usersById = new Map<string, User>([
    [supplier.id, supplier],
    [otherSupplier.id, otherSupplier],
  ]);
  const users = mockOf(UsersService);
  users.getWithProfiles.mockImplementation((id: string) => Promise.resolve(usersById.get(id)!));

  const categoryStore = new Map<string, ProductCategory>();
  const addCategory = (overrides: Partial<ProductCategory> = {}) => {
    const c = build(ProductCategory, {
      id: uuid(),
      parentId: null,
      code: 'SOFA',
      name: 'Sofa',
      isActive: true,
      defaultModelUrl: null,
      costCategory: 'FURNITURE',
      ...overrides,
    });
    categoryStore.set(c.id, c);
    return c;
  };
  const categories = mockOf(ProductCategoriesRepository);
  categories.findByIdForUpdate.mockImplementation((id: string) =>
    Promise.resolve(categoryStore.get(id) ?? null),
  );

  const store = new Map<string, Product>();
  const repo = mockOf(ProductsRepository);
  repo.findById.mockImplementation((id: string) => Promise.resolve(store.get(id) ?? null));
  repo.findByIdForUpdate.mockImplementation((id: string) => Promise.resolve(store.get(id) ?? null));
  repo.findLastBlockCodeSeq.mockImplementation((code: string) =>
    Promise.resolve(
      Math.max(
        0,
        ...[...store.values()]
          .filter((p) => p.blockCode.startsWith(`${code}-`))
          .map((p) => Number(p.blockCode.slice(code.length + 1))),
      ),
    ),
  );
  repo.saveIfSkuAvailable.mockImplementation((p: Product) => {
    const taken = [...store.values()].some(
      (o) => o.id !== p.id && o.supplierId === p.supplierId && o.sku === p.sku,
    );
    if (taken) return Promise.resolve(null);
    p.id ??= uuid();
    store.set(p.id, p);
    return Promise.resolve(p);
  });
  repo.saveFileKeys.mockResolvedValue(undefined as never);

  const styles = mockOf(DesignStylesService);
  styles.findByIds.mockResolvedValue([]);

  const clock = new FakeClock();
  const storage = new InMemoryFileStorage();
  const events = new EventEmitter2();
  const uow = fakeUnitOfWork();
  const catalog = new CatalogService(categories, users, uow, storage);
  const service = new ProductsService(repo, catalog, styles, uow, clock, storage, events);

  const addProduct = (overrides: Partial<Product> = {}) => {
    const p = makeProduct({ supplierId: supplier.id, ...overrides });
    store.set(p.id, p);
    return p;
  };
  const input = (categoryId: string, overrides: Partial<CreateProductInput> = {}): CreateProductInput =>
    ({
      categoryId,
      sku: 'SOFA-JP-001',
      name: 'Sofa gỗ sồi Japandi',
      description: null,
      brand: null,
      material: null,
      colorName: null,
      colorCode: null,
      widthMm: 2000,
      depthMm: 900,
      heightMm: 800,
      unit: 'PIECE',
      price: '15900000.00',
      stockStatus: 'IN_STOCK',
      specifications: null,
      status: 'ACTIVE',
      styleIds: [],
      ...overrides,
    }) as CreateProductInput;

  return {
    service,
    repo,
    store,
    categories,
    users,
    styles,
    storage,
    clock,
    events,
    supplier,
    otherSupplier,
    asSupplier: authOf(supplier),
    asOtherSupplier: authOf(otherSupplier),
    addCategory,
    addProduct,
    input,
  };
}
