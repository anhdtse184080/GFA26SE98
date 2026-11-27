import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { ServiceUnavailableError } from '../../common/errors/index.js';
import {
  EMBEDDING_DIMENSIONS,
  TEXT_EMBEDDER,
  type TextEmbedder,
} from '../../common/ports/text-embedder.js';
import { UnitOfWork } from '../../database/unit-of-work.js';
import type { RoomType } from '../apartments/entities/room.entity.js';
import { CatalogService } from '../catalog/catalog.service.js';
import { DesignStylesService } from '../design-styles/design-styles.service.js';
import {
  DESIGN_STYLE_CHANGED_EVENT,
  type DesignStyleChangedEvent,
} from '../design-styles/entities/design-style.entity.js';
import {
  type Product,
  PRODUCT_CHANGED_EVENT,
  type ProductChangedEvent,
} from '../products/entities/product.entity.js';
import { ProductsService } from '../products/products.service.js';
import {
  AiKnowledgeDocumentsService,
  type AttributeOptions,
  type EnrichmentPlan,
  type SourceDocument,
} from './ai-knowledge-documents.service.js';
import type { AiSuggestedProduct } from './entities/ai-generation.entity.js';
import type {
  ColorFamily,
  KnowledgeSourceType,
  MaterialFamily,
  SizeClass,
} from './entities/knowledge-chunk.entity.js';
import {
  KnowledgeChunksRepository,
  type ProductChunkFeatures,
  type SimilarChunk,
  type StyleChunkFilter,
} from './knowledge-chunks.repository.js';

/** Hash lưu khi làm giàu lỗi: khác hash mong đợi nên lần index sau thử lại. */
const UNENRICHED_HASH_PREFIX = 'unenriched:';

export interface IndexSourceResult {
  indexed: number;
  unchanged: number;
  removed: number;
}

export interface ReindexResult {
  styles: IndexSourceResult;
  products: IndexSourceResult;
}

/** Bộ lọc tool `search_products` (thương hiệu dạng chữ người dùng gõ, service chuẩn hóa). */
export interface ProductSearchFilter {
  categoryCode?: string;
  styleCode?: string;
  minPrice?: string;
  maxPrice?: string;
  colorFamily?: ColorFamily;
  materialFamily?: MaterialFamily;
  roomType?: RoomType;
  sizeClass?: SizeClass;
  brand?: string;
}

/** Sản phẩm tìm được cho trợ lý AI: thẻ hiển thị + dữ liệu gửi lại cho model. */
export interface FoundProduct {
  card: AiSuggestedProduct;
  /** Thông tin đầy đủ hơn cho model (không gửi cho client). */
  details: Record<string, unknown>;
}

/**
 * Kho tri thức RAG (`knowledge_chunks`, DB_CONTEXT §4.7, v21): index phong cách (`STYLE_GUIDE`) và sản phẩm (`PRODUCT`)
 * bằng embedding OpenAI (768 chiều) + index BM25, tìm lai (lọc trước theo nhóm thuộc tính → BM25 + vector → RRF).
 * Văn bản / nhóm thuộc tính / phần LLM làm giàu dựng ở `AiKnowledgeDocumentsService`. Mỗi nguồn một chunk;
 * `contentHash` (theo đầu vào) không đổi thì không làm giàu / embed lại. Cập nhật khi sản phẩm / phong cách đổi (event,
 * lỗi chỉ ghi log) hoặc `npm run ai:index`. Giá không đưa vào chunk: giá chính thức luôn đọc lại từ `products`.
 */
@Injectable()
export class AiKnowledgeService {
  private readonly logger = new Logger(AiKnowledgeService.name);

  constructor(
    private readonly chunks: KnowledgeChunksRepository,
    private readonly documents: AiKnowledgeDocumentsService,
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
    return {
      styles: await this.syncAllStyles(),
      products: await this.syncAllProducts(),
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
      await this.syncDocuments('PRODUCT', [
        this.documents.productDocument(product),
      ]);
    } catch (error) {
      this.logger.warn(
        `Không cập nhật được chunk RAG của sản phẩm ${event.productId}: ${errorMessage(error)}`,
      );
    }
  }

  /** Phong cách đổi → index lại phong cách và các sản phẩm gắn nó (mô tả phong cách nằm trong đầu vào làm giàu). */
  @OnEvent(DESIGN_STYLE_CHANGED_EVENT)
  async onDesignStyleChanged(event: DesignStyleChangedEvent): Promise<void> {
    if (!this.embedder.isConfigured()) return;
    try {
      const style = await this.styles.get(event.styleId);
      if (!style.isActive) {
        await this.chunks.deleteSource('STYLE_GUIDE', style.id);
      } else {
        await this.syncDocuments('STYLE_GUIDE', [
          this.documents.styleDocument(style),
        ]);
      }
      // Chỉ sản phẩm có hash đổi (gắn phong cách này) được làm giàu / embed lại.
      await this.syncAllProducts();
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

  /** Lựa chọn nhóm thuộc tính cho tham số lọc của tool; `null` khi từ điển chưa nạp được. */
  attributeOptions(): AttributeOptions | null {
    return this.documents.attributeOptions();
  }

  /** Đoạn hướng dẫn phong cách gần câu hỏi nhất (văn bản để đưa vào prompt). */
  async searchStyleGuides(
    query: string,
    limit: number,
    filter: StyleChunkFilter = {},
  ): Promise<string[]> {
    const [embedding] = await this.embedder.embed([query]);
    const found = await this.uow.run(() =>
      this.chunks.searchStyleGuides(query, embedding, filter, limit),
    );
    return found.map((c) => c.chunkText);
  }

  /**
   * Sản phẩm gần mô tả nhất, khớp bộ lọc; giá / trạng thái đọc lại từ `products` (chỉ sản phẩm chọn được),
   * giữ thứ tự điểm.
   */
  async searchProducts(
    query: string,
    filter: ProductSearchFilter,
    limit: number,
  ): Promise<FoundProduct[]> {
    const { brand, ...rest } = filter;
    const brandKey = brand ? this.documents.brandKey(brand) : '';
    const [embedding] = await this.embedder.embed([query]);
    const found = await this.uow.run(() =>
      this.chunks.searchProducts(
        query,
        embedding,
        { ...rest, ...(brandKey ? { brandKey } : {}) },
        limit,
      ),
    );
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

  /**
   * Gợi ý combo: nhiều lượt tìm sản phẩm cùng lúc (một lần gọi embedding cho mọi câu), giữ `score` RRF để chấm độ liên
   * quan. Chỉ trả id + điểm; giá / trạng thái bên gọi đọc lại từ `products`.
   */
  async searchProductCandidates(
    requests: readonly {
      query: string;
      filter: Omit<ProductSearchFilter, 'brand'>;
      limit: number;
    }[],
  ): Promise<SimilarChunk[][]> {
    if (!requests.length) return [];
    const embeddings = await this.embedder.embed(requests.map((r) => r.query));
    return this.uow.run(async () => {
      const results: SimilarChunk[][] = [];
      for (const [i, r] of requests.entries()) {
        results.push(
          await this.chunks.searchProducts(
            r.query,
            embeddings[i],
            r.filter,
            r.limit,
          ),
        );
      }
      return results;
    });
  }

  /** Nhóm màu / chất liệu + embedding đã index của các sản phẩm (gợi ý combo chấm độ hài hòa). */
  findProductFeatures(
    productIds: readonly string[],
  ): Promise<ProductChunkFeatures[]> {
    return this.chunks.findProductFeatures(productIds);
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

  private async syncAllStyles(): Promise<IndexSourceResult> {
    const styles = await this.styles.list(true);
    return this.syncDocuments(
      'STYLE_GUIDE',
      styles.map((s) => this.documents.styleDocument(s)),
      true,
    );
  }

  private async syncAllProducts(): Promise<IndexSourceResult> {
    const products = await this.products.findChoosableWithDetails();
    return this.syncDocuments(
      'PRODUCT',
      products.map((p) => this.documents.productDocument(p)),
      true,
    );
  }

  /**
   * Ghi các nguồn có hash đổi; `removeMissing` = `documents` là toàn bộ nguồn của loại đó, xóa chunk của nguồn không
   * còn trong danh sách.
   */
  private async syncDocuments(
    sourceType: KnowledgeSourceType,
    documents: SourceDocument[],
    removeMissing = false,
  ): Promise<IndexSourceResult> {
    const plan =
      sourceType === 'PRODUCT'
        ? await this.documents.prepareEnrichment()
        : null;
    const existing = await this.chunks.findContentHashes(
      sourceType,
      removeMissing ? undefined : documents.map((d) => d.sourceId),
    );
    const changed = documents.filter(
      (d) => existing.get(d.sourceId) !== this.contentHash(d, plan),
    );
    await this.writeDocuments(sourceType, changed, plan);
    const removed = removeMissing
      ? await this.uow.run(() =>
          this.chunks.deleteSourcesNotIn(
            sourceType,
            documents.map((d) => d.sourceId),
          ),
        )
      : 0;
    return {
      indexed: changed.length,
      unchanged: documents.length - changed.length,
      removed,
    };
  }

  /** Làm giàu (sản phẩm) + embed (ngoài transaction) rồi thay chunk của từng nguồn trong một transaction. */
  private async writeDocuments(
    sourceType: KnowledgeSourceType,
    documents: SourceDocument[],
    plan: EnrichmentPlan | null,
  ): Promise<void> {
    if (!documents.length) return;
    const enriched = plan
      ? await this.documents.enrich(documents, plan)
      : documents.map(() => null);
    const texts = documents.map((d, i) => {
      const extra = enriched[i];
      return extra ? `${d.text}\n${extra.text}` : d.text;
    });
    const vectors = await this.embedder.embed(texts);
    await this.uow.run(async () => {
      for (const [i, doc] of documents.entries()) {
        const hash = this.contentHash(doc, plan);
        const failed = plan !== null && doc.enrichmentInput && !enriched[i];
        await this.chunks.replaceForSource(sourceType, doc.sourceId, [
          {
            chunkText: texts[i],
            embedding: vectors[i],
            styleId: doc.styleId,
            metadata: {
              ...doc.metadata,
              contentHash: failed ? `${UNENRICHED_HASH_PREFIX}${hash}` : hash,
              embeddingModel: this.embedder.modelName,
              ...(enriched[i] ? { enrichment: enriched[i].meta } : {}),
            },
          },
        ]);
      }
    });
  }

  /**
   * Hash theo **đầu vào** (output LLM mỗi lần một khác): model + số chiều embedding, từ điển thuộc tính, văn bản nguồn;
   * sản phẩm thêm prompt / model làm giàu và mô tả phong cách đã gắn.
   */
  private contentHash(
    doc: SourceDocument,
    plan: EnrichmentPlan | null,
  ): string {
    const enrichment = doc.enrichmentInput
      ? `${plan?.key ?? 'no-enrichment'}\n${doc.enrichmentInput.styleGuides}`
      : '';
    return createHash('sha256')
      .update(
        [
          this.embedder.modelName,
          EMBEDDING_DIMENSIONS,
          this.documents.dictionaryVersion,
          enrichment,
          doc.text,
        ].join('\n'),
      )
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

/** Thẻ sản phẩm gợi ý (sản phẩm nạp kèm danh mục, phong cách, supplier: `findChoosableWithDetails`). */
export function suggestedProductCard(product: Product): AiSuggestedProduct {
  return {
    id: product.id,
    name: product.name,
    price: product.price,
    unit: product.unit,
    categoryName: product.category?.name ?? null,
    supplierName: product.supplier?.companyName ?? null,
    styleNames: (product.styles ?? []).flatMap((ps) =>
      ps.style ? [ps.style.name] : [],
    ),
    hasThumbnail: product.thumbnailKey !== null,
  };
}

function toFoundProduct(product: Product): FoundProduct {
  const card = suggestedProductCard(product);
  const styleNames = card.styleNames;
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
