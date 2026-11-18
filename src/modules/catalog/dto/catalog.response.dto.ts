import type { Paginated } from '../../../common/pagination/paginated.js';
import type {
  CostCategory,
  ProductCategory,
} from '../entities/product-category.entity.js';

export class CategoryResponseDto {
  id: string;
  parentId: string | null;
  code: string;
  name: string;
  isActive: boolean;
  /** Danh mục có model mẫu (file upload hoặc đường dẫn tạm của seed) */
  hasDefaultModel: boolean;
  /**
   * Nơi tải model mẫu khi món chưa có sản phẩm thật: `/product-categories/:id/model-3d` (file Admin upload, cần token)
   * hoặc đường dẫn tĩnh tạm `/models/placeholders/...` (frontend tự phục vụ); null = chưa có
   */
  defaultModelUrl: string | null;
  costCategory: CostCategory | null;

  static from(category: ProductCategory): CategoryResponseDto {
    return Object.assign(new CategoryResponseDto(), {
      id: category.id,
      parentId: category.parentId,
      code: category.code,
      name: category.name,
      isActive: category.isActive,
      hasDefaultModel: category.defaultModelUrl !== null,
      defaultModelUrl: category.modelUrl(),
      costCategory: category.costCategory,
    });
  }
}

export class CategoryPageResponseDto {
  items: CategoryResponseDto[];
  page: number;
  limit: number;
  total: number;

  static from(page: Paginated<ProductCategory>): CategoryPageResponseDto {
    return Object.assign(new CategoryPageResponseDto(), {
      items: page.items.map((c) => CategoryResponseDto.from(c)),
      page: page.page,
      limit: page.limit,
      total: page.total,
    });
  }
}
