import { describe, expect, it } from 'vitest';
import { BusinessRuleError, ForbiddenError, NotFoundError } from '../../../src/common/errors/index.js';
import {
  MAX_MODEL_3D_BYTES,
  MAX_THUMBNAIL_BYTES,
} from '../../../src/modules/products/products.service.js';
import { caught, glbFile, makeAuthUser, pngFile, textFile, uuid } from '../../helpers/index.js';
import { createProductsHarness } from './products-harness.js';

describe('UT_ProductFiles', () => {
  it('UT_ProductFiles UTCID01 - ảnh PNG trong giới hạn → lưu file; ghi khóa thumbnail', async () => {
    const h = createProductsHarness();
    const product = h.addProduct();
    const saved = await h.service.uploadThumbnail(product.id, h.asSupplier, pngFile(MAX_THUMBNAIL_BYTES, 'thumb.png'));
    expect(saved.thumbnailKey).toMatch(new RegExp(`^products/${product.id}/thumbnail-\\d+\\.png$`));
    expect(h.storage.has(saved.thumbnailKey!)).toBe(true);
    expect(h.repo.saveFileKeys).toHaveBeenCalledWith(product);
  });

  it('UT_ProductFiles UTCID02 - model .glb trong giới hạn → lưu file; ghi khóa model 3D', async () => {
    const h = createProductsHarness();
    const product = h.addProduct();
    const saved = await h.service.uploadModel3d(product.id, h.asSupplier, glbFile(1024, 'sofa.glb'));
    expect(saved.model3dKey).toMatch(/\.glb$/);
    expect(h.storage.has(saved.model3dKey!)).toBe(true);
  });

  it('UT_ProductFiles UTCID03 - sai loại file → BusinessRuleError (code thật INVALID_IMAGE_FILE / INVALID_MODEL_FILE, Excel ghi INVALID_FILE_TYPE)', async () => {
    const h = createProductsHarness();
    const product = h.addProduct();
    const image = await caught(h.service.uploadThumbnail(product.id, h.asSupplier, textFile('a.png')));
    expect(image).toBeInstanceOf(BusinessRuleError);
    expect(image.code).toBe('INVALID_IMAGE_FILE');
    const model = await caught(h.service.uploadModel3d(product.id, h.asSupplier, pngFile(64, 'a.glb')));
    expect(model).toBeInstanceOf(BusinessRuleError);
    expect(model.code).toBe('INVALID_MODEL_FILE');
    expect(product.thumbnailKey).toBeNull();
    expect(product.model3dKey).toBeNull();
  });

  it('UT_ProductFiles UTCID04 - file vượt giới hạn 1 byte → bị chặn 422 (BusinessRuleError; interceptor multer cũng chặn ở cùng giới hạn)', async () => {
    const h = createProductsHarness();
    const product = h.addProduct();
    const image = await caught(
      h.service.uploadThumbnail(product.id, h.asSupplier, pngFile(MAX_THUMBNAIL_BYTES + 1, 'big.png')),
    );
    expect(image).toBeInstanceOf(BusinessRuleError);
    expect(image.code).toBe('INVALID_IMAGE_FILE');
    const model = await caught(
      h.service.uploadModel3d(product.id, h.asSupplier, glbFile(MAX_MODEL_3D_BYTES + 1, 'big.glb')),
    );
    expect(model.code).toBe('INVALID_MODEL_FILE');
    expect(h.storage.keys()).toHaveLength(0);
  });

  // ---------- UTCID bổ sung (tăng coverage) ----------

  /** Sản phẩm ACTIVE của supplier đang hợp tác, đã có ảnh + model. */
  async function withFiles() {
    const h = createProductsHarness();
    const product = h.addProduct({ sku: 'SOFA-01', supplier: h.supplier.supplierProfile! });
    await h.service.uploadThumbnail(product.id, h.asSupplier, pngFile(256, 'thumb.png'));
    await h.service.uploadModel3d(product.id, h.asSupplier, glbFile(1024, 'sofa.glb'));
    return { h, product };
  }

  it('UT_ProductFiles UTCID05 - Designer tải ảnh và model 3D của sản phẩm ACTIVE → trả file đúng loại', async () => {
    const { h, product } = await withFiles();
    const designer = makeAuthUser('DESIGNER');

    const thumb = await h.service.downloadFile(product.id, 'thumbnail', designer);
    expect(thumb).toMatchObject({ contentType: 'image/png', fileName: 'SOFA-01-thumbnail.png' });
    expect(thumb.data.length).toBe(256);
    const model = await h.service.downloadFile(product.id, 'model-3d', designer);
    expect(model).toMatchObject({ contentType: 'model/gltf-binary', fileName: 'SOFA-01-model-3d.glb' });
  });

  it('UT_ProductFiles UTCID06 - Staff tải model 3D → ForbiddenError MODEL_3D_FORBIDDEN (ảnh vẫn tải được)', async () => {
    const { h, product } = await withFiles();
    const staff = makeAuthUser('STAFF');

    const error = await caught(h.service.downloadFile(product.id, 'model-3d', staff));
    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.code).toBe('MODEL_3D_FORBIDDEN');
    expect((await h.service.downloadFile(product.id, 'thumbnail', staff)).contentType).toBe('image/png');
  });

  it('UT_ProductFiles UTCID07 - sản phẩm chưa có file / file đã mất trên storage → NotFoundError PRODUCT_FILE_NOT_FOUND', async () => {
    const h = createProductsHarness();
    const product = h.addProduct();
    const none = await caught(h.service.downloadFile(product.id, 'thumbnail', h.asSupplier));
    expect(none).toBeInstanceOf(NotFoundError);
    expect(none.code).toBe('PRODUCT_FILE_NOT_FOUND');

    product.model3dKey = 'products/x/lost.glb';
    const lost = await caught(h.service.readProductFile(product.id, 'model-3d'));
    expect(lost.code).toBe('PRODUCT_FILE_NOT_FOUND');
    expect((await caught(h.service.readProductFile(uuid(), 'thumbnail'))).code).toBe('PRODUCT_NOT_FOUND');
  });

  it('UT_ProductFiles UTCID08 - thay ảnh đại diện → khóa mới; file cũ bị xóa sau khi lưu', async () => {
    const { h, product } = await withFiles();
    const oldKey = product.thumbnailKey!;
    h.clock.advance(1000);

    const saved = await h.service.uploadThumbnail(product.id, h.asSupplier, pngFile(128, 'new.png'));

    expect(saved.thumbnailKey).not.toBe(oldKey);
    expect(h.storage.has(saved.thumbnailKey!)).toBe(true);
    expect(h.storage.has(oldKey)).toBe(false);
    // readProductFile (module designs) không kiểm role.
    expect((await h.service.readProductFile(product.id, 'thumbnail')).data.length).toBe(128);
  });

  it('UT_ProductFiles UTCID09 - ghi khóa vào DB lỗi → xóa file vừa lưu, giữ file cũ, ném lỗi', async () => {
    const { h, product } = await withFiles();
    const oldKey = product.thumbnailKey!;
    h.repo.saveFileKeys.mockRejectedValueOnce(new Error('db down'));
    h.clock.advance(1000);

    const error = await caught(h.service.uploadThumbnail(product.id, h.asSupplier, pngFile(64, 'x.png')));

    expect(error.message).toBe('db down');
    expect(h.storage.keys().filter((k) => k.includes('thumbnail'))).toEqual([oldKey]);
  });

  it('UT_ProductFiles UTCID10 - Supplier khác upload file cho sản phẩm không phải của mình → NotFoundError PRODUCT_NOT_FOUND', async () => {
    const h = createProductsHarness();
    const product = h.addProduct();
    const error = await caught(h.service.uploadThumbnail(product.id, h.asOtherSupplier, pngFile(64)));
    expect(error).toBeInstanceOf(NotFoundError);
    expect(error.code).toBe('PRODUCT_NOT_FOUND');
    expect(h.storage.keys()).toHaveLength(0);
  });
});
