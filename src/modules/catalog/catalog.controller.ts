import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Res,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiConsumes, ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Roles } from '../../common/auth/decorators.js';
import {
  requiredFile,
  SingleFileUpload,
  type UploadedFileData,
} from '../../common/upload/single-file-upload.js';
import {
  CatalogService,
  invalidCategoryModelFile,
  MAX_CATEGORY_MODEL_BYTES,
} from './catalog.service.js';
import {
  AdminListCategoriesQueryDto,
  CreateCategoryDto,
  UpdateCategoryDto,
} from './dto/catalog.dto.js';
import {
  CategoryPageResponseDto,
  CategoryResponseDto,
} from './dto/catalog.response.dto.js';

const FILE_BODY: Parameters<typeof ApiBody>[0] = {
  schema: {
    type: 'object',
    required: ['file'],
    properties: { file: { type: 'string', format: 'binary' } },
  },
};

/**
 * Danh mục sản phẩm dùng chung: `/product-categories` (Supplier/Designer/Staff xem để chọn),
 * `/admin/product-categories` (Admin tạo/sửa/ẩn). Không có DELETE danh mục: ẩn bằng `isActive`.
 * Model mẫu (.glb): Admin upload / gỡ ở `/admin/product-categories/:id/model-3d`, mọi người đã đăng nhập tải
 * ở `/product-categories/:id/model-3d`.
 */
@ApiTags('catalog')
@Controller()
export class CatalogController {
  constructor(private readonly catalog: CatalogService) {}

  /** Danh mục đang hoạt động, danh sách phẳng kèm `parentId` (FE tự dựng cây). */
  @Roles('SUPPLIER', 'DESIGNER', 'STAFF', 'ADMIN')
  @Get('product-categories')
  async listActive(): Promise<CategoryResponseDto[]> {
    const categories = await this.catalog.listActiveCategories();
    return categories.map((c) => CategoryResponseDto.from(c));
  }

  /**
   * Model mẫu (.glb) của danh mục (mọi người đã đăng nhập, kể cả khách xem 3D). Có `ETag`; `If-None-Match` khớp → 304.
   * Chưa upload / đang dùng đường dẫn tạm `/models/...` → 404 CATEGORY_MODEL_NOT_FOUND.
   */
  @Roles('CUSTOMER', 'DESIGNER', 'STAFF', 'SUPPLIER', 'ADMIN')
  @Get('product-categories/:id/model-3d')
  @ApiProduces('model/gltf-binary')
  async downloadModel3d(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Headers('if-none-match') ifNoneMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    const file = await this.catalog.downloadDefaultModel(id, ifNoneMatch);
    res.setHeader('ETag', file.etag);
    res.setHeader('Cache-Control', 'private, no-cache');
    if (!file.data) {
      res.status(HttpStatus.NOT_MODIFIED);
      return undefined;
    }
    return new StreamableFile(file.data, {
      type: file.contentType,
      length: file.data.length,
      disposition: `inline; filename="${file.fileName}"`,
    });
  }

  // ---------- Admin ----------

  /** Mọi danh mục (kể cả đang ẩn), lọc theo trạng thái, từ khóa; có phân trang. */
  @Roles('ADMIN')
  @Get('admin/product-categories')
  async adminList(
    @Query() query: AdminListCategoriesQueryDto,
  ): Promise<CategoryPageResponseDto> {
    const page = await this.catalog.searchCategories(
      { isActive: query.isActive, keyword: query.q },
      { page: query.page, limit: query.limit },
    );
    return CategoryPageResponseDto.from(page);
  }

  @Roles('ADMIN')
  @Get('admin/product-categories/:id')
  async adminDetail(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<CategoryResponseDto> {
    return CategoryResponseDto.from(await this.catalog.getCategory(id));
  }

  /** Tạo danh mục (gốc hoặc con). Trùng `code` → 409 CATEGORY_CODE_EXISTS. */
  @Roles('ADMIN')
  @Post('admin/product-categories')
  async create(@Body() dto: CreateCategoryDto): Promise<CategoryResponseDto> {
    const category = await this.catalog.createCategory({
      parentId: dto.parentId ?? null,
      code: dto.code,
      name: dto.name,
      isActive: dto.isActive ?? true,
      defaultModelUrl: dto.defaultModelUrl ?? null,
      costCategory: dto.costCategory ?? null,
    });
    return CategoryResponseDto.from(category);
  }

  /** Đổi tên, danh mục cha (không tạo vòng → 422 CATEGORY_CYCLE), model minh họa, nhóm dự toán; `isActive: false` để ẩn. */
  @Roles('ADMIN')
  @Patch('admin/product-categories/:id')
  async update(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateCategoryDto,
  ): Promise<CategoryResponseDto> {
    const category = await this.catalog.updateCategory(id, {
      parentId: dto.parentId,
      name: dto.name,
      isActive: dto.isActive,
      defaultModelUrl: dto.defaultModelUrl,
      costCategory: dto.costCategory,
    });
    return CategoryResponseDto.from(category);
  }

  /**
   * Upload / thay model mẫu (multipart field `file`): glTF binary `.glb` ≤ 50 MB; file cũ bị xóa sau khi lưu xong.
   * Sai định dạng / quá lớn → 422 INVALID_MODEL_FILE.
   */
  @Roles('ADMIN')
  @Put('admin/product-categories/:id/model-3d')
  @UseInterceptors(
    SingleFileUpload('file', MAX_CATEGORY_MODEL_BYTES, () =>
      invalidCategoryModelFile(),
    ),
  )
  @ApiConsumes('multipart/form-data')
  @ApiBody(FILE_BODY)
  async uploadModel3d(
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile(requiredFile()) file: UploadedFileData,
  ): Promise<CategoryResponseDto> {
    return CategoryResponseDto.from(
      await this.catalog.uploadDefaultModel(id, file),
    );
  }

  /** Gỡ model mẫu (xóa file); món chưa chọn sản phẩm thì phía 3D dùng hình hộp. */
  @Roles('ADMIN')
  @Delete('admin/product-categories/:id/model-3d')
  @HttpCode(HttpStatus.NO_CONTENT)
  async removeModel3d(
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.catalog.removeDefaultModel(id);
  }
}
