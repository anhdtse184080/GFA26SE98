import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user.js';
import {
  BadRequestError,
  BusinessRuleError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../common/errors/index.js';
import type {
  PageRequest,
  Paginated,
} from '../../common/pagination/paginated.js';
import {
  FILE_STORAGE,
  type FileStorage,
} from '../../common/ports/file-storage.js';
import { GLB_CONTENT_TYPE, isGlb } from '../../common/upload/glb.js';
import type { UploadedFileData } from '../../common/upload/single-file-upload.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { UsersService } from '../users/users.service.js';
import {
  categoryModelPath,
  type ProductCategory,
  type ProductCategoryPatch,
} from './entities/product-category.entity.js';
import {
  type CategorySearchFilter,
  type NewProductCategory,
  ProductCategoriesRepository,
} from './product-categories.repository.js';

export type CreateCategoryInput = NewProductCategory;

export const MAX_CATEGORY_MODEL_BYTES = 50 * 1024 * 1024;

/** Model mẫu tải về: nội dung + metadata để controller dựng response. `data = null`: ETag khớp, trả 304. */
export interface CategoryModelFile {
  data: Buffer | null;
  contentType: string;
  fileName: string;
  etag: string;
}

/** Dùng cả ở interceptor upload (multer chặn file vượt giới hạn). */
export function invalidCategoryModelFile(): BusinessRuleError {
  return new BusinessRuleError(
    'INVALID_MODEL_FILE',
    'Model 3D phải là file glTF binary (.glb), tối đa 50 MB',
    { allowedTypes: [GLB_CONTENT_TYPE], maxBytes: MAX_CATEGORY_MODEL_BYTES },
  );
}

export interface UpdateCategoryInput extends ProductCategoryPatch {
  /** `undefined` = giữ nguyên, `null` = thành danh mục gốc. */
  parentId?: string | null;
}

/**
 * Danh mục sản phẩm **dùng chung** dạng cây: chỉ Admin tạo/sửa/ẩn; Supplier, Designer, Staff xem danh mục
 * đang hoạt động để chọn. Không xóa: ẩn bằng `is_active`.
 * Model mẫu (.glb) của danh mục: Admin upload, lưu FileStorage (`default_model_url` = khóa), không gắn vào dự án
 * (món chỉ trỏ `category_id`, mỗi lần xem tải theo id danh mục).
 * Module `products` dùng `getActiveSupplierId`, `getUsableCategoryForUpdate` khi ghi sản phẩm.
 */
@Injectable()
export class CatalogService {
  private readonly logger = new Logger(CatalogService.name);

  constructor(
    private readonly categories: ProductCategoriesRepository,
    private readonly users: UsersService,
    private readonly uow: UnitOfWork,
    @Inject(FILE_STORAGE) private readonly storage: FileStorage,
  ) {}

  // ---------- Danh mục ----------

  /** Danh mục đang hoạt động (phẳng, kèm `parentId`), để chọn khi tạo sản phẩm / đổi mẫu. */
  listActiveCategories(): Promise<ProductCategory[]> {
    return this.categories.findAll(true);
  }

  /** Admin: mọi danh mục, lọc theo trạng thái/từ khóa, có phân trang. */
  searchCategories(
    filter: CategorySearchFilter,
    page: PageRequest,
  ): Promise<Paginated<ProductCategory>> {
    return this.categories.search(filter, page);
  }

  /** @throws NotFoundError `CATEGORY_NOT_FOUND` */
  getCategory(id: string): Promise<ProductCategory> {
    return this.getCategoryOrThrow(id);
  }

  /**
   * @throws NotFoundError `CATEGORY_NOT_FOUND` (danh mục cha không có)
   * @throws ConflictError `CATEGORY_CODE_EXISTS`
   */
  async createCategory(input: CreateCategoryInput): Promise<ProductCategory> {
    return this.uow.run(async () => {
      if (input.parentId !== null) {
        await this.getCategoryOrThrow(input.parentId);
      }
      const category = await this.categories.createIfCodeAvailable(input);
      if (!category) {
        throw new ConflictError(
          'CATEGORY_CODE_EXISTS',
          'Mã danh mục đã tồn tại',
          { code: input.code },
        );
      }
      return category;
    });
  }

  /**
   * @throws BusinessRuleError `CATEGORY_CYCLE`
   * @throws NotFoundError `CATEGORY_NOT_FOUND`
   */
  async updateCategory(
    id: string,
    input: UpdateCategoryInput,
  ): Promise<ProductCategory> {
    return this.uow.run(async () => {
      const category = await this.getCategoryOrThrow(id);
      const { parentId, defaultModelUrl, ...patch } = input;
      this.applyLegacyModelPath(category, defaultModelUrl);
      if (parentId !== undefined) {
        if (parentId !== null) {
          await this.getCategoryOrThrow(parentId);
          await this.assertNoCycle(id, parentId);
        }
        category.moveTo(parentId);
      }
      category.update(patch);
      return this.categories.save(category);
    });
  }

  // ---------- Model mẫu ----------

  /**
   * Admin upload / thay model mẫu (.glb ≤ 50 MB). Lưu file mới ngoài transaction → ghi khóa → commit xong mới xóa
   * file cũ (chỉ khi là khóa FileStorage; đường dẫn tạm `/models/...` không xóa gì). Ghi DB lỗi thì xóa file mới.
   * @throws BusinessRuleError `INVALID_MODEL_FILE`
   * @throws NotFoundError `CATEGORY_NOT_FOUND`
   */
  async uploadDefaultModel(
    id: string,
    file: UploadedFileData,
  ): Promise<ProductCategory> {
    if (!isGlb(file.buffer, MAX_CATEGORY_MODEL_BYTES)) {
      throw invalidCategoryModelFile();
    }
    await this.getCategoryOrThrow(id);
    const key = `catalog/categories/${id}/${randomUUID()}.glb`;
    await this.storage.save(key, file.buffer, GLB_CONTENT_TYPE);

    let previousKey: string | null;
    try {
      previousKey = await this.replaceDefaultModel(id, key);
    } catch (error) {
      await this.deleteFileQuietly(key);
      throw error;
    }
    if (previousKey) await this.deleteFileQuietly(previousKey);
    return this.getCategoryOrThrow(id);
  }

  /**
   * Admin gỡ model mẫu: `default_model_url = null`, commit xong xóa file (nếu là khóa FileStorage).
   * Danh mục chưa có model thì không đổi gì.
   * @throws NotFoundError `CATEGORY_NOT_FOUND`
   */
  async removeDefaultModel(id: string): Promise<void> {
    const previousKey = await this.replaceDefaultModel(id, null);
    if (previousKey) await this.deleteFileQuietly(previousKey);
  }

  /**
   * Model mẫu (.glb) để xem 3D; mọi người đã đăng nhập (kể cả danh mục đang ẩn: món cũ vẫn cần model).
   * Đường dẫn tạm `/models/...` không phục vụ ở đây (frontend tự phục vụ) → 404.
   * ETag theo khóa file (đổi khi thay file); `ifNoneMatch` khớp → `data = null` (304), không đọc storage.
   * @throws NotFoundError `CATEGORY_NOT_FOUND` | `CATEGORY_MODEL_NOT_FOUND`
   */
  async downloadDefaultModel(
    id: string,
    ifNoneMatch?: string,
  ): Promise<CategoryModelFile> {
    const category = await this.getCategoryOrThrow(id);
    const key = category.storedModelKey();
    if (!key) throw this.modelNotFound(id);
    const etag = modelTag(key);
    const file = {
      contentType: GLB_CONTENT_TYPE,
      fileName: `${category.code.toLowerCase()}-model-3d.glb`,
      etag,
    };
    if (ifNoneMatch?.split(',').some((tag) => tag.trim() === etag)) {
      return { ...file, data: null };
    }
    const data = await this.storage.read(key);
    if (!data) throw this.modelNotFound(id);
    return { ...file, data };
  }

  // ---------- Dùng chung với module products ----------

  /**
   * Supplier đang hợp tác (`partnership_status = ACTIVE`) mới được ghi sản phẩm. `users.status` do JwtAuthGuard kiểm tra.
   * @throws ForbiddenError `SUPPLIER_PROFILE_MISSING`
   * @throws BusinessRuleError `SUPPLIER_NOT_ACTIVE`
   */
  async getActiveSupplierId(actor: AuthUser): Promise<string> {
    const profile = (await this.users.getWithProfiles(actor.id))
      .supplierProfile;
    if (!profile) {
      throw new ForbiddenError(
        'SUPPLIER_PROFILE_MISSING',
        'Tài khoản không có hồ sơ nhà cung cấp',
      );
    }
    if (profile.partnershipStatus !== 'ACTIVE') {
      throw new BusinessRuleError(
        'SUPPLIER_NOT_ACTIVE',
        'Nhà cung cấp không còn trong trạng thái hợp tác',
        { partnershipStatus: profile.partnershipStatus },
      );
    }
    return profile.userId;
  }

  /**
   * Danh mục của sản phẩm phải tồn tại và đang hoạt động. Khóa dòng danh mục đến hết transaction
   * (gọi bên trong `UnitOfWork.run`) để đánh số `block_code` tuần tự.
   * @throws NotFoundError `CATEGORY_NOT_FOUND`
   * @throws BusinessRuleError `CATEGORY_INACTIVE`
   */
  async getUsableCategoryForUpdate(
    categoryId: string,
  ): Promise<ProductCategory> {
    const category = await this.categories.findByIdForUpdate(categoryId);
    if (!category) throw this.categoryNotFound(categoryId);
    if (!category.isActive) {
      throw new BusinessRuleError(
        'CATEGORY_INACTIVE',
        'Danh mục sản phẩm đang bị ẩn',
        { categoryId },
      );
    }
    return category;
  }

  /** `code` → id của danh mục đang hoạt động (module designs gán danh mục cho món theo tên block). Không có → bỏ qua. */
  async findActiveCategoryIdsByCodes(
    codes: readonly string[],
  ): Promise<Map<string, string>> {
    const categories = await this.categories.findActiveByCodes(codes);
    return new Map(categories.map((c) => [c.code, c.id]));
  }

  // ---------- Private ----------

  /** Ghi khóa mới (hoặc `null`), trả khóa FileStorage cũ cần xóa sau commit (đường dẫn tạm → `null`). */
  private replaceDefaultModel(
    id: string,
    key: string | null,
  ): Promise<string | null> {
    return this.uow.run(async () => {
      const category = await this.categories.findByIdForUpdate(id);
      if (!category) throw this.categoryNotFound(id);
      const previousKey = category.storedModelKey();
      category.replaceDefaultModel(key);
      await this.categories.save(category);
      return previousKey !== key ? previousKey : null;
    });
  }

  /**
   * Field cũ `defaultModelUrl` của PATCH (đã validate: `null`, đường dẫn tạm, hoặc đường dẫn API model):
   * - Đường dẫn API của chính danh mục → bỏ qua (form cũ gửi lại giá trị đọc được); của danh mục khác → 400.
   * - Danh mục đang có model upload → bỏ qua (gỡ qua `DELETE .../model-3d`, không để form cũ ghi đè).
   * - Còn lại ghi như cũ.
   * @throws BadRequestError `INVALID_DEFAULT_MODEL_URL`
   */
  private applyLegacyModelPath(
    category: ProductCategory,
    value: string | null | undefined,
  ): void {
    if (value === undefined) return;
    if (value?.startsWith('/product-categories/')) {
      if (value !== categoryModelPath(category.id)) {
        throw new BadRequestError(
          'INVALID_DEFAULT_MODEL_URL',
          'defaultModelUrl trỏ tới model của danh mục khác',
          { categoryId: category.id, defaultModelUrl: value },
        );
      }
      return;
    }
    if (category.storedModelKey()) return;
    category.update({ defaultModelUrl: value });
  }

  private modelNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'CATEGORY_MODEL_NOT_FOUND',
      'Danh mục chưa có model mẫu được upload',
      { categoryId: id },
    );
  }

  private async deleteFileQuietly(key: string): Promise<void> {
    try {
      await this.storage.delete(key);
    } catch (error) {
      this.logger.warn(
        `Không xóa được file ${key}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async getCategoryOrThrow(id: string): Promise<ProductCategory> {
    const category = await this.categories.findById(id);
    if (!category) throw this.categoryNotFound(id);
    return category;
  }

  private categoryNotFound(id: string): NotFoundError {
    return new NotFoundError(
      'CATEGORY_NOT_FOUND',
      'Không tìm thấy danh mục sản phẩm',
      { categoryId: id },
    );
  }

  /**
   * Danh mục cha mới không được là chính nó hoặc con cháu của nó.
   * @throws BusinessRuleError `CATEGORY_CYCLE`
   */
  private async assertNoCycle(id: string, parentId: string): Promise<void> {
    const chain = await this.categories.findSelfAndAncestorIds(parentId);
    if (chain.includes(id)) {
      throw new BusinessRuleError(
        'CATEGORY_CYCLE',
        'Danh mục cha không được là chính nó hoặc danh mục con của nó',
        { categoryId: id, parentId },
      );
    }
  }
}

/** ETag theo khóa file (khóa chứa uuid mới mỗi lần upload). */
function modelTag(key: string): string {
  return `"${key.slice(key.lastIndexOf('/') + 1, key.lastIndexOf('.'))}"`;
}
