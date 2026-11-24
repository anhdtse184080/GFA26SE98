import { Injectable } from '@nestjs/common';
import { TransactionContext } from '../../database/transaction-context.js';
import {
  KnowledgeChunk,
  type KnowledgeChunkMetadata,
  type KnowledgeSourceType,
} from './entities/knowledge-chunk.entity.js';

export interface NewKnowledgeChunk {
  chunkText: string;
  embedding: number[];
  styleId: string | null;
  metadata: KnowledgeChunkMetadata;
}

/** Kết quả tìm tương tự: `distance` = khoảng cách cosine (0 = giống hệt). */
export interface SimilarChunk {
  sourceId: string;
  chunkText: string;
  distance: number;
}

export interface ProductChunkFilter {
  categoryCode?: string;
  styleCode?: string;
  /** Chuỗi số thập phân (VND), so trong SQL. */
  minPrice?: string;
  maxPrice?: string;
}

/** Vector → literal pgvector `[x,y,...]`. */
function toVectorLiteral(embedding: readonly number[]): string {
  return `[${embedding.join(',')}]`;
}

/**
 * `knowledge_chunks`. Tìm tương tự bằng `embedding <=> $1::vector` (cosine, index HNSW). Chunk `PRODUCT` JOIN
 * `products` / `product_categories` / `product_styles` / `design_styles` / `supplier_profiles` chỉ để lọc (sản phẩm
 * ACTIVE của supplier đang hợp tác, giá, danh mục, phong cách).
 */
@Injectable()
export class KnowledgeChunksRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(KnowledgeChunk);
  }

  /** `source_id` → `metadata.contentHash` của các chunk một loại nguồn (để bỏ qua nguồn không đổi). */
  async findContentHashes(
    sourceType: KnowledgeSourceType,
  ): Promise<Map<string, string>> {
    const rows: { source_id: string; hash: string | null }[] =
      await this.tx.manager.query(
        `SELECT DISTINCT ON (source_id) source_id, metadata->>'contentHash' AS hash
         FROM knowledge_chunks WHERE source_type = $1
         ORDER BY source_id, created_at DESC`,
        [sourceType],
      );
    return new Map(rows.map((r) => [r.source_id, r.hash ?? '']));
  }

  /** Thay toàn bộ chunk của một nguồn (xóa cũ, ghi mới). Gọi trong transaction. */
  async replaceForSource(
    sourceType: KnowledgeSourceType,
    sourceId: string,
    chunks: readonly NewKnowledgeChunk[],
  ): Promise<void> {
    await this.repo.delete({ sourceType, sourceId });
    if (!chunks.length) return;
    await this.repo.insert(
      chunks.map((c) => ({
        sourceType,
        sourceId,
        projectId: null,
        styleId: c.styleId,
        roomType: null,
        chunkText: c.chunkText,
        embedding: c.embedding,
        metadata: c.metadata,
      })),
    );
  }

  /** Xóa chunk của các nguồn không còn trong `keepSourceIds` (sản phẩm ngừng bán, phong cách bị ẩn). Trả số dòng xóa. */
  async deleteSourcesNotIn(
    sourceType: KnowledgeSourceType,
    keepSourceIds: readonly string[],
  ): Promise<number> {
    // DELETE qua `query()` (Postgres) trả `[rows, rowCount]`.
    const [, count]: [unknown[], number] = await this.tx.manager.query(
      `DELETE FROM knowledge_chunks
       WHERE source_type = $1 AND NOT (source_id = ANY($2::uuid[]))`,
      [sourceType, [...keepSourceIds]],
    );
    return count;
  }

  async deleteSource(
    sourceType: KnowledgeSourceType,
    sourceId: string,
  ): Promise<void> {
    await this.repo.delete({ sourceType, sourceId });
  }

  /** Chunk `STYLE_GUIDE` gần câu hỏi nhất (phong cách đang hoạt động). */
  async searchStyleGuides(
    embedding: readonly number[],
    limit: number,
  ): Promise<SimilarChunk[]> {
    const rows: { source_id: string; chunk_text: string; distance: number }[] =
      await this.tx.manager.query(
        `SELECT k.source_id, k.chunk_text, k.embedding <=> $1::vector AS distance
         FROM knowledge_chunks k
         JOIN design_styles s ON s.id = k.source_id AND s.is_active
         WHERE k.source_type = 'STYLE_GUIDE'
         ORDER BY k.embedding <=> $1::vector
         LIMIT $2`,
        [toVectorLiteral(embedding), limit],
      );
    return rows.map((r) => ({
      sourceId: r.source_id,
      chunkText: r.chunk_text,
      distance: Number(r.distance),
    }));
  }

  /** Chunk `PRODUCT` gần câu hỏi nhất, chỉ sản phẩm chọn được và khớp bộ lọc. */
  async searchProducts(
    embedding: readonly number[],
    filter: ProductChunkFilter,
    limit: number,
  ): Promise<SimilarChunk[]> {
    const rows: { source_id: string; chunk_text: string; distance: number }[] =
      await this.tx.manager.query(
        `SELECT k.source_id, k.chunk_text, k.embedding <=> $1::vector AS distance
         FROM knowledge_chunks k
         JOIN products p ON p.id = k.source_id AND p.status = 'ACTIVE'
         JOIN supplier_profiles sp ON sp.user_id = p.supplier_id AND sp.partnership_status = 'ACTIVE'
         JOIN product_categories c ON c.id = p.category_id
         WHERE k.source_type = 'PRODUCT'
           AND ($2::text IS NULL OR c.code = $2)
           AND ($3::text IS NULL OR EXISTS (
             SELECT 1 FROM product_styles ps JOIN design_styles ds ON ds.id = ps.style_id
             WHERE ps.product_id = p.id AND ds.code = $3))
           AND ($4::numeric IS NULL OR p.price >= $4::numeric)
           AND ($5::numeric IS NULL OR p.price <= $5::numeric)
         ORDER BY k.embedding <=> $1::vector
         LIMIT $6`,
        [
          toVectorLiteral(embedding),
          filter.categoryCode ?? null,
          filter.styleCode ?? null,
          filter.minPrice ?? null,
          filter.maxPrice ?? null,
          limit,
        ],
      );
    return rows.map((r) => ({
      sourceId: r.source_id,
      chunkText: r.chunk_text,
      distance: Number(r.distance),
    }));
  }

  /** Số chunk theo loại nguồn (Admin xem tình trạng index). */
  async countBySourceType(): Promise<
    { sourceType: KnowledgeSourceType; chunks: number; lastIndexedAt: Date }[]
  > {
    const rows: {
      source_type: KnowledgeSourceType;
      chunks: number;
      last_indexed_at: Date;
    }[] = await this.tx.manager.query(
      `SELECT source_type, count(*)::int AS chunks, max(created_at) AS last_indexed_at
       FROM knowledge_chunks GROUP BY source_type ORDER BY source_type`,
    );
    return rows.map((r) => ({
      sourceType: r.source_type,
      chunks: r.chunks,
      lastIndexedAt: r.last_indexed_at,
    }));
  }
}
