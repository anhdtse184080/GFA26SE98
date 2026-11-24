import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ServiceUnavailableError } from '../../common/errors/index.js';
import {
  TEXT_EMBEDDER,
  type TextEmbedder,
} from '../../common/ports/text-embedder.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { DesignStylesService } from '../design-styles/design-styles.service.js';
import {
  DESIGN_STYLE_CHANGED_EVENT,
  type DesignStyle,
  type DesignStyleChangedEvent,
} from '../design-styles/entities/design-style.entity.js';
import {
  type Product,
  PRODUCT_CHANGED_EVENT,
  type ProductChangedEvent,
} from '../products/entities/product.entity.js';
import { ProductsService } from '../products/products.service.js';
import type { AiSuggestedProduct } from './entities/ai-generation.entity.js';
import type {
  KnowledgeChunkMetadata,
  KnowledgeSourceType,
} from './entities/knowledge-chunk.entity.js';
import {
  KnowledgeChunksRepository,
  type ProductChunkFilter,
} from './knowledge-chunks.repository.js';

/** Mô tả sản phẩm dài thì cắt bớt trước khi embed. */
const MAX_PRODUCT_DESCRIPTION_CHARS = 1000;

export interface IndexSourceResult {
  indexed: number;
  unchanged: number;
  removed: number;
}

export interface ReindexResult {
  styles: IndexSourceResult;
  products: IndexSourceResult;
}

/** Sản phẩm tìm được cho trợ lý AI: thẻ hiển thị + dữ liệu gửi lại cho model. */
export interface FoundProduct {
  card: AiSuggestedProduct;
  /** Thông tin đầy đủ hơn cho model (không gửi cho client). */
  details: Record<string, unknown>;
}

/** Một nguồn cần index: văn bản + metadata đã tính sẵn. */
interface SourceDocument {
  sourceId: string;
  styleId: string | null;
  text: string;
  metadata: Omit<KnowledgeChunkMetadata, 'contentHash' | 'embeddingModel'>;
}

/**
 * Kho tri thức RAG (`knowledge_chunks`, DB_CONTEXT §4.7): index phong cách (`STYLE_GUIDE`) và sản phẩm (`PRODUCT`)
 * bằng embedding OpenAI, tìm tương tự cho trợ lý AI. Mỗi nguồn một chunk; `contentHash` không đổi thì không embed lại.
 * Cập nhật khi sản phẩm / phong cách đổi (event, lỗi chỉ ghi log) hoặc `npm run ai:index` (index lại toàn bộ).
 * Giá không đưa vào chunk: giá chính thức luôn đọc lại từ `products` khi trả kết quả.
 */
@Injectable()
export class AiKnowledgeService {
  private readonly logger = new Logger(AiKnowledgeService.name);

  constructor(
    private readonly chunks: KnowledgeChunksRepository,
    private readonly products: ProductsService,
    private readonly styles: DesignStylesService,
    private readonly catalog: CatalogService,
    private readonly uow: UnitOfWork,
    @Inject(TEXT_EMBEDDER) private readonly embedder: TextEmbedder,
  ) {}

  // ---------- Index ----------

  /**
   * Index lại toàn bộ phong cách đang hoạt động và sản phẩm chọn được; xóa chunk của nguồn không còn.
   * @throws ServiceUnavailableError `AI_PROVIDER_NOT_CONFIGURED`
   */
  async reindexAll(): Promise<ReindexResult> {
    this.assertEmbedderConfigured();
    const styles = await this.styles.list(true);
    const products = await this.products.findChoosableWithDetails();
    return {
      styles: await this.syncSource(
        'STYLE_GUIDE',
        styles.map((s) => this.styleDocument(s)),
      ),
      products: await this.syncSource(
        'PRODUCT',
        products.map((p) => this.productDocument(p)),
      ),
    };
  }

  /** Tình trạng index theo loại nguồn (lọc một loại nếu truyền). */
  async getIndexStatus(sourceType?: KnowledgeSourceType) {
    const rows = await this.chunks.countBySourceType();
    return sourceType ? rows.filter((r) => r.sourceType === sourceType) : rows;
  }

  @OnEvent(PRODUCT_CHANGED_EVENT)
  async onProductChanged(event: ProductChangedEvent): Promise<void> {
    if (!this.embedder.isConfigured()) return;
    try {
      const [product] = await this.products.findChoosableWithDetails([
        event.productId,
      ]);
      if (!product) {
        await this.chunks.deleteSource('PRODUCT', event.productId);
        return;
      }
      await this.writeDocuments('PRODUCT', [this.productDocument(product)]);
    } catch (error) {
      this.logger.warn(
        `Không cập nhật được chunk RAG của sản phẩm ${event.productId}: ${errorMessage(error)}`,
      );
    }
  }

  @OnEvent(DESIGN_STYLE_CHANGED_EVENT)
  async onDesignStyleChanged(event: DesignStyleChangedEvent): Promise<void> {
    if (!this.embedder.isConfigured()) return;
    try {
      const style = await this.styles.get(event.styleId);
      if (!style.isActive) {
        await this.chunks.deleteSource('STYLE_GUIDE', style.id);
        return;
      }
      await this.writeDocuments('STYLE_GUIDE', [this.styleDocument(style)]);
    } catch (error) {
      this.logger.warn(
        `Không cập nhật được chunk RAG của phong cách ${event.styleId}: ${errorMessage(error)}`,
      );
    }
  }

  // ---------- Tìm ----------

  isConfigured(): boolean {
    return this.embedder.isConfigured();
  }

  /** Đoạn hướng dẫn phong cách gần câu hỏi nhất (văn bản để đưa vào prompt). */
  async searchStyleGuides(query: string, limit: number): Promise<string[]> {
    const [embedding] = await this.embedder.embed([query]);
    const found = await this.chunks.searchStyleGuides(embedding, limit);
    return found.map((c) => c.chunkText);
  }

  /**
   * Sản phẩm gần mô tả nhất, khớp bộ lọc; giá / trạng thái đọc lại từ `products` (chỉ sản phẩm chọn được),
   * giữ thứ tự độ giống.
   */
  async searchProducts(
    query: string,
    filter: ProductChunkFilter,
    limit: number,
  ): Promise<FoundProduct[]> {
    const [embedding] = await this.embedder.embed([query]);
    const found = await this.chunks.searchProducts(embedding, filter, limit);
    if (!found.length) return [];
    const products = await this.products.findChoosableWithDetails(
      found.map((c) => c.sourceId),
    );
    const byId = new Map(products.map((p) => [p.id, p]));
    return found.flatMap((c) => {
      const product = byId.get(c.sourceId);
      return product ? [toFoundProduct(product)] : [];
    });
  }

  /** Mã danh mục đang hoạt động (enum cho tool `search_products`). */
  async listCategoryCodes(): Promise<{ code: string; name: string }[]> {
    const categories = await this.catalog.listActiveCategories();
    return categories.map((c) => ({ code: c.code, name: c.name }));
  }

  /** Mã phong cách đang hoạt động (enum cho tool `search_products`). */
  async listStyleCodes(): Promise<{ code: string; name: string }[]> {
    const styles = await this.styles.list(true);
    return styles.map((s) => ({ code: s.code, name: s.name }));
  }

  // ---------- Private ----------

  /** Ghi các nguồn đổi nội dung, xóa nguồn không còn trong `documents`. */
  private async syncSource(
    sourceType: KnowledgeSourceType,
    documents: SourceDocument[],
  ): Promise<IndexSourceResult> {
    const existing = await this.chunks.findContentHashes(sourceType);
    const changed = documents.filter(
      (d) => existing.get(d.sourceId) !== this.contentHash(d.text),
    );
    await this.writeDocuments(sourceType, changed);
    const removed = await this.uow.run(() =>
      this.chunks.deleteSourcesNotIn(
        sourceType,
        documents.map((d) => d.sourceId),
      ),
    );
    return {
      indexed: changed.length,
      unchanged: documents.length - changed.length,
      removed,
    };
  }

  /** Embed (ngoài transaction) rồi thay chunk của từng nguồn trong một transaction. */
  private async writeDocuments(
    sourceType: KnowledgeSourceType,
    documents: SourceDocument[],
  ): Promise<void> {
    if (!documents.length) return;
    const vectors = await this.embedder.embed(documents.map((d) => d.text));
    await this.uow.run(async () => {
      for (const [i, doc] of documents.entries()) {
        await this.chunks.replaceForSource(sourceType, doc.sourceId, [
          {
            chunkText: doc.text,
            embedding: vectors[i],
            styleId: doc.styleId,
            metadata: {
              ...doc.metadata,
              contentHash: this.contentHash(doc.text),
              embeddingModel: this.embedder.modelName,
            },
          },
        ]);
      }
    });
  }

  private styleDocument(style: DesignStyle): SourceDocument {
    const text = [
      `Phong cách thiết kế: ${style.name} (mã ${style.code})`,
      style.description?.trim() ?? '',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      sourceId: style.id,
      styleId: style.id,
      text,
      metadata: { styleCode: style.code },
    };
  }

  private productDocument(product: Product): SourceDocument {
    const styleNames = (product.styles ?? []).flatMap((ps) =>
      ps.style ? [ps.style.name] : [],
    );
    const styleCodes = (product.styles ?? []).flatMap((ps) =>
      ps.style ? [ps.style.code] : [],
    );
    const description = product.description
      ?.trim()
      .slice(0, MAX_PRODUCT_DESCRIPTION_CHARS);
    const lines = [
      `Sản phẩm: ${product.name}`,
      product.category
        ? `Danh mục: ${product.category.name} (${product.category.code})`
        : null,
      product.brand ? `Thương hiệu: ${product.brand}` : null,
      product.material ? `Chất liệu: ${product.material}` : null,
      product.colorName ? `Màu: ${product.colorName}` : null,
      dimensionsText(product) ? `Kích thước: ${dimensionsText(product)}` : null,
      styleNames.length ? `Phong cách: ${styleNames.join(', ')}` : null,
      description ? `Mô tả: ${description}` : null,
    ];
    return {
      sourceId: product.id,
      styleId: null,
      text: lines.filter((l): l is string => l !== null).join('\n'),
      metadata: { categoryCode: product.category?.code, styleCodes },
    };
  }

  private contentHash(text: string): string {
    return createHash('sha256')
      .update(`${this.embedder.modelName}\n${text}`)
      .digest('hex');
  }

  /** @throws ServiceUnavailableError `AI_PROVIDER_NOT_CONFIGURED` */
  private assertEmbedderConfigured(): void {
    if (!this.embedder.isConfigured()) {
      throw new ServiceUnavailableError(
        'AI_PROVIDER_NOT_CONFIGURED',
        'Chưa cấu hình dịch vụ AI (OPENAI_API_KEY)',
      );
    }
  }
}

function dimensionsText(product: Product): string | null {
  const parts = [product.widthMm, product.depthMm, product.heightMm];
  if (parts.every((v) => v === null)) return null;
  return `${parts.map((v) => v ?? '?').join(' x ')} mm (rộng x sâu x cao)`;
}

function toFoundProduct(product: Product): FoundProduct {
  const styleNames = (product.styles ?? []).flatMap((ps) =>
    ps.style ? [ps.style.name] : [],
  );
  const card: AiSuggestedProduct = {
    id: product.id,
    name: product.name,
    price: product.price,
    unit: product.unit,
    categoryName: product.category?.name ?? null,
    supplierName: product.supplier?.companyName ?? null,
    styleNames,
    hasThumbnail: product.thumbnailKey !== null,
  };
  return {
    card,
    details: {
      id: product.id,
      name: product.name,
      priceVnd: product.price,
      unit: product.unit,
      category: product.category?.code ?? null,
      supplier: card.supplierName,
      brand: product.brand,
      material: product.material,
      color: product.colorName,
      dimensions: dimensionsText(product),
      styles: styleNames,
      stockStatus: product.stockStatus,
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
