import { Logger } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { EMBEDDING_DIMENSIONS } from '../../../src/common/ports/text-embedder.js';
import { AiKnowledgeDocumentsService } from '../../../src/modules/ai/ai-knowledge-documents.service.js';
import { PromptTemplate } from '../../../src/modules/ai/entities/prompt-template.entity.js';
import { PromptTemplatesRepository } from '../../../src/modules/ai/prompt-templates.repository.js';
import { CatalogService } from '../../../src/modules/catalog/catalog.service.js';
import { ProductCategory } from '../../../src/modules/catalog/entities/product-category.entity.js';
import { DesignStyle } from '../../../src/modules/design-styles/entities/design-style.entity.js';
import { build, FakeAiChatModel, makeProduct, mockOf, uuid } from '../../helpers/index.js';
import { createAiHarness } from './ai-harness.js';

describe('UT_KnowledgeIndex', () => {
  it('UT_KnowledgeIndex UTCID01 - sản phẩm ACTIVE → lưu chunk và embedding', async () => {
    const h = await createAiHarness();
    const product = h.addProduct({ name: 'Sofa Japandi' });

    await h.knowledge.onProductChanged({ productId: product.id });

    expect(h.chunks.replaceForSource).toHaveBeenCalledTimes(1);
    const [sourceType, sourceId, chunks] = h.chunks.replaceForSource.mock.calls[0];
    expect(sourceType).toBe('PRODUCT');
    expect(sourceId).toBe(product.id);
    expect(chunks).toHaveLength(1);
    expect(chunks[0].chunkText).toContain('Sofa Japandi');
    expect(chunks[0].embedding).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(chunks[0].metadata).toMatchObject({ embeddingModel: 'fake-embedding', contentHash: expect.any(String) });
  });

  it('UT_KnowledgeIndex UTCID02 - sản phẩm được sửa → chunk cũ bị thay; nội dung không đổi thì không embed lại', async () => {
    const h = await createAiHarness();
    const product = h.addProduct({ name: 'Sofa v1' });
    const hashes = new Map<string, string>();
    h.chunks.findContentHashes.mockImplementation(() => Promise.resolve(new Map(hashes)));
    h.chunks.replaceForSource.mockImplementation((_t, id, chunks) => {
      hashes.set(id, chunks[0].metadata.contentHash as string);
      return Promise.resolve();
    });

    await h.knowledge.onProductChanged({ productId: product.id });
    // Không đổi gì → bỏ qua.
    await h.knowledge.onProductChanged({ productId: product.id });
    expect(h.chunks.replaceForSource).toHaveBeenCalledTimes(1);

    (product as { name: string }).name = 'Sofa v2';
    await h.knowledge.onProductChanged({ productId: product.id });

    expect(h.chunks.replaceForSource).toHaveBeenCalledTimes(2);
    const last = h.chunks.replaceForSource.mock.calls[1];
    expect(last[1]).toBe(product.id);
    expect(last[2][0].chunkText).toContain('Sofa v2');
    expect(h.embedder.calls).toHaveLength(2);

    // Ngừng bán → xóa chunk của nguồn.
    (product as { status: string }).status = 'INACTIVE';
    await h.knowledge.onProductChanged({ productId: product.id });
    expect(h.chunks.deleteSource).toHaveBeenCalledWith('PRODUCT', product.id);
  });

  it('UT_KnowledgeIndex UTCID03 - embedding provider lỗi → ghi log; sản phẩm khác vẫn tiếp tục', async () => {
    const h = await createAiHarness();
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const a = h.addProduct({ name: 'A' });
    const b = h.addProduct({ name: 'B' });

    h.embedder.mode = 'error';
    await expect(h.knowledge.onProductChanged({ productId: a.id })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(a.id));
    expect(h.chunks.replaceForSource).not.toHaveBeenCalled();

    h.embedder.mode = 'fixed';
    await h.knowledge.onProductChanged({ productId: b.id });
    expect(h.chunks.replaceForSource).toHaveBeenCalledWith('PRODUCT', b.id, expect.any(Array));
    warn.mockRestore();
  });

  it('UT_KnowledgeIndex UTCID04 - Admin xem thống kê index → trả số lượng theo loại nguồn', async () => {
    const h = await createAiHarness();
    const rows = [
      { sourceType: 'PRODUCT', chunks: 120, sources: 120 },
      { sourceType: 'STYLE_GUIDE', chunks: 8, sources: 8 },
    ];
    h.chunks.countBySourceType.mockResolvedValue(rows as never);

    expect(await h.knowledge.getIndexStatus()).toEqual(rows);
    expect(await h.knowledge.getIndexStatus('STYLE_GUIDE')).toEqual([rows[1]]);
  });

  // ---------- UTCID bổ sung (tăng coverage): AiKnowledgeDocumentsService thật + từ điển thật ai-knowledge/attribute-dictionary.md ----------

  async function docsService() {
    const catalog = mockOf(CatalogService);
    catalog.listActiveCategories.mockResolvedValue([
      build(ProductCategory, { code: 'SOFA' }),
      build(ProductCategory, { code: 'BED' }),
    ]);
    const templates = mockOf(PromptTemplatesRepository);
    const model = new FakeAiChatModel();
    const service = new AiKnowledgeDocumentsService(catalog, templates, model);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await service.onModuleInit();
    return { service, catalog, templates, model, warn };
  }

  const sofaCategory = () => build(ProductCategory, { id: uuid(), code: 'SOFA', name: 'Sofa' });
  const japandi = () =>
    build(DesignStyle, { id: uuid(), code: 'JAPANDI', name: 'Japandi', description: 'Gỗ sồi sáng màu, vải lanh, tông be và trắng kem.', isActive: true });

  it('UT_KnowledgeIndex UTCID05 - nạp từ điển thuộc tính lúc khởi động → có phiên bản (SHA-256) và danh sách lựa chọn màu / chất liệu / phòng / cỡ cho tool', async () => {
    const { service, warn } = await docsService();

    expect(service.dictionaryVersion).toMatch(/^[0-9a-f]{64}$/);
    const options = service.attributeOptions()!;
    expect(options.colors).toContainEqual({ code: 'BEIGE', label: 'be' });
    expect(options.materials).toContainEqual({ code: 'WOOD', label: 'gỗ' });
    expect(options.rooms).toContainEqual({ code: 'LIVING_ROOM', label: 'phòng khách' });
    expect(options.sizes.map((s) => s.code)).toEqual(['SMALL', 'MEDIUM', 'LARGE']);
    // Danh mục trong từ điển nhưng không ACTIVE trong catalog → chỉ cảnh báo.
    expect(warn.mock.calls.some(([m]) => String(m).includes('ARMCHAIR'))).toBe(true);
    warn.mockRestore();
  });

  it('UT_KnowledgeIndex UTCID06 - tài liệu sản phẩm → gán nhóm màu, chất liệu (ưu tiên cột material), phòng, cỡ, thương hiệu; không đưa giá vào văn bản', async () => {
    const { service, warn } = await docsService();
    const style = japandi();
    const product = makeProduct({
      name: 'Sofa Mori',
      category: sofaCategory(),
      brand: 'Nhà Xinh  ĐẸP',
      material: 'Khung gỗ sồi, đệm vải lanh',
      colorName: 'Trắng kem',
      description: 'Đặt cạnh bàn đá marble.',
      widthMm: 2500,
      price: '15900000.00',
      styles: [{ productId: 'p', styleId: style.id, style } as never],
    });

    const doc = service.productDocument(product);

    expect(doc.metadata).toMatchObject({
      categoryCode: 'SOFA',
      styleCodes: ['JAPANDI'],
      colorFamilies: ['WHITE'], // "trắng kem" khớp trước, không khớp thêm "kem" (BEIGE)
      materialFamilies: ['WOOD', 'FABRIC'], // không lấy "đá marble" trong mô tả
      roomTypes: ['LIVING_ROOM'],
      sizeClass: 'LARGE',
      brandKey: 'nha xinh dep',
    });
    expect(doc.text).toContain('Phong cách: Japandi');
    expect(doc.text).toContain('Cỡ: ');
    expect(doc.text).not.toContain('15900000');
    expect(doc.enrichmentInput!.styleGuides).toContain('- Japandi: Gỗ sồi sáng màu');
    warn.mockRestore();
  });

  it('UT_KnowledgeIndex UTCID07 - tên màu không có trong từ điển → suy nhóm màu từ mã hex; không vật liệu → dò trong mô tả; cỡ theo ngưỡng', async () => {
    const { service, warn } = await docsService();
    const cases: [string, string][] = [
      ['#1E3A8A', 'BLUE'],
      ['#FFFFFF', 'WHITE'],
      ['#111111', 'BLACK'],
      ['#808080', 'GRAY'],
      ['#2E7D32', 'GREEN'],
      ['#C62828', 'RED'],
      ['#6B3E1F', 'BROWN'],
    ];
    for (const [hex, family] of cases) {
      const doc = service.productDocument(
        makeProduct({ category: sofaCategory(), colorName: 'Màu độc quyền', colorCode: hex, material: null, description: 'Chân thép sơn tĩnh điện', widthMm: 2000 }),
      );
      expect(doc.metadata.colorFamilies).toEqual([family]);
      expect(doc.metadata.materialFamilies).toEqual(['METAL']);
      expect(doc.metadata.sizeClass).toBe('MEDIUM');
    }
    const small = service.productDocument(makeProduct({ category: sofaCategory(), widthMm: 1500, colorCode: 'not-hex' }));
    expect(small.metadata.sizeClass).toBe('SMALL');
    expect(small.metadata.colorFamilies).toBeUndefined();
    warn.mockRestore();
  });

  it('UT_KnowledgeIndex UTCID08 - tài liệu phong cách → văn bản có tên, mã, mô tả và nhóm màu / chất liệu', async () => {
    const { service, warn } = await docsService();
    const style = japandi();

    const doc = service.styleDocument(style);

    expect(doc).toMatchObject({ sourceId: style.id, styleId: style.id });
    expect(doc.text.split('\n')[0]).toBe('Phong cách thiết kế: Japandi (mã JAPANDI)');
    expect(doc.metadata).toMatchObject({ styleCode: 'JAPANDI', materialFamilies: ['WOOD', 'FABRIC'] });
    expect(doc.metadata.colorFamilies).toEqual(expect.arrayContaining(['WHITE', 'BEIGE']));
    expect(doc.text).toContain('Nhóm chất liệu: gỗ, vải');
    warn.mockRestore();
  });

  it('UT_KnowledgeIndex UTCID09 - LLM làm giàu chunk sản phẩm → chỉ giữ các dòng có nhãn cho phép; ghi model, phiên bản prompt, số token', async () => {
    const { service, templates, model, warn } = await docsService();
    templates.findActiveByCode.mockResolvedValue(
      build(PromptTemplate, { id: 'tpl', code: 'PRODUCT_KNOWLEDGE_ENRICHMENT', version: 3, template: 'SP: {{productData}} | PC: {{styleGuides}}' }),
    );
    model.reply = '**Đặc điểm:** Khung gỗ chắc\n- Hợp phong cách vì: tông gỗ sáng\nGhi chú: bỏ dòng này\nĐặc điểm: lặp lại';
    const doc = service.productDocument(makeProduct({ name: 'Sofa Mori', category: sofaCategory() }));

    const plan = (await service.prepareEnrichment())!;
    const [result] = await service.enrich([doc], plan);

    expect(plan.key).toBe('tpl:3:fake-model');
    expect(result!.text).toBe('Đặc điểm: Khung gỗ chắc\nHợp phong cách vì: tông gỗ sáng');
    expect(result!.meta).toEqual({ promptVersion: 3, model: 'fake-model', inputTokens: 10, outputTokens: 20 });
    expect(model.turns[0].instructions).toContain('PC: (sản phẩm chưa gắn phong cách)');
    warn.mockRestore();
  });

  it('UT_KnowledgeIndex UTCID10 - LLM lỗi / trả sai định dạng / chưa cấu hình / chưa seed prompt → không làm giàu (null), không ném lỗi', async () => {
    const { service, templates, model, warn } = await docsService();
    const template = build(PromptTemplate, { id: 'tpl', code: 'PRODUCT_KNOWLEDGE_ENRICHMENT', version: 1, template: '{{productData}}' });
    const doc = service.productDocument(makeProduct({ category: sofaCategory() }));
    const plan = { template, key: 'k' };

    model.mode = 'error';
    expect(await service.enrich([doc], plan)).toEqual([null]);
    model.mode = 'fixed';
    model.reply = 'Không có nhãn nào hợp lệ';
    expect(await service.enrich([doc], plan)).toEqual([null]);
    // Tài liệu phong cách không có enrichmentInput → bỏ qua.
    expect(await service.enrich([service.styleDocument(japandi())], plan)).toEqual([null]);

    templates.findActiveByCode.mockResolvedValue(null);
    expect(await service.prepareEnrichment()).toBeNull();
    model.configured = false;
    expect(await service.prepareEnrichment()).toBeNull();
    expect(templates.findActiveByCode).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
