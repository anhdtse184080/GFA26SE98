import { Injectable } from '@nestjs/common';
import type { RoomType } from '../apartments/entities/room.entity.js';
import { TransactionContext } from '../../database/transaction-context.js';
import {
  type ColorFamily,
  KnowledgeChunk,
  type KnowledgeChunkMetadata,
  type KnowledgeSourceType,
  type MaterialFamily,
  type SizeClass,
} from './entities/knowledge-chunk.entity.js';

export interface NewKnowledgeChunk {
  chunkText: string;
  embedding: number[];
  styleId: string | null;
  metadata: KnowledgeChunkMetadata;
}

/** Kết quả tìm lai: `score` = điểm RRF (cao hơn = gần hơn). */
export interface SimilarChunk {
  sourceId: string;
  chunkText: string;
  score: number;
}

/** Thuộc tính đã index của một sản phẩm (không có chunk → không có dòng). */
export interface ProductChunkFeatures {
  productId: string;
  colorFamilies: ColorFamily[];
  materialFamilies: MaterialFamily[];
  embedding: number[] | null;
}

export interface StyleChunkFilter {
  colorFamily?: ColorFamily;
  materialFamily?: MaterialFamily;
}

export interface ProductChunkFilter extends StyleChunkFilter {
  categoryCode?: string;
  styleCode?: string;
  /** Chuỗi số thập phân (VND), so trong SQL. */
  minPrice?: string;
  maxPrice?: string;
  roomType?: RoomType;
  sizeClass?: SizeClass;
  /** Khóa thương hiệu đã chuẩn hóa (viết thường, bỏ dấu); khớp chuỗi con của `metadata.brandKey`. */
  brandKey?: string;
}

/** Số ứng viên mỗi nhánh (BM25, vector) trước khi trộn. */
const HYBRID_CANDIDATES = 50;
/** Hằng số k của Reciprocal Rank Fusion: điểm = Σ 1 / (k + hạng). */
const RRF_K = 60;

/** Vector → literal pgvector `[x,y,...]`. */
function toVectorLiteral(embedding: readonly number[]): string {
  return `[${embedding.join(',')}]`;
}

/**
 * Hai nhánh xếp hạng trên tập `filtered` (CTE do câu gọi định nghĩa) rồi trộn bằng RRF: BM25 (`chunk_text ||| $1`,
 * `pdb.score`, pg_search) và cosine (`embedding <=> $2::vector`, HNSW). Câu hỏi không có từ nào BM25 nhận → chỉ còn
 * nhánh vector. `$3` = số ứng viên mỗi nhánh, `$4` = số kết quả.
 */
const HYBRID_RANKING = `
  lexical AS (
    SELECT k.id, row_number() OVER (ORDER BY pdb.score(k.id) DESC) AS rnk
    FROM knowledge_chunks k
    WHERE k.chunk_text ||| $1 AND k.id IN (SELECT id FROM filtered)
    ORDER BY pdb.score(k.id) DESC
    LIMIT $3
  ),
  semantic AS (
    SELECT k.id, row_number() OVER (ORDER BY k.embedding <=> $2::vector) AS rnk
    FROM knowledge_chunks k
    WHERE k.id IN (SELECT id FROM filtered)
    ORDER BY k.embedding <=> $2::vector
    LIMIT $3
  )
  SELECT k.source_id, k.chunk_text,
    COALESCE(1.0 / (${RRF_K} + l.rnk), 0) + COALESCE(1.0 / (${RRF_K} + s.rnk), 0) AS score
  FROM knowledge_chunks k
  LEFT JOIN lexical l ON l.id = k.id
  LEFT JOIN semantic s ON s.id = k.id
  WHERE l.id IS NOT NULL OR s.id IS NOT NULL
  ORDER BY score DESC, k.id
  LIMIT $4`;

/**
 * `knowledge_chunks`. Tìm lai (v21): lọc trước theo điều kiện nghiệp vụ + nhóm thuộc tính trong `metadata`, rồi BM25
 * (pg_search) + vector (pgvector) trộn bằng RRF. Chunk `PRODUCT` JOIN `products` / `product_categories` /
 * `product_styles` / `design_styles` / `supplier_profiles` chỉ để lọc (sản phẩm ACTIVE của supplier đang hợp tác,
 * giá, danh mục, phong cách). Hàm tìm phải gọi trong transaction (`SET LOCAL hnsw.iterative_scan`).
 */
@Injectable()
export class KnowledgeChunksRepository {
  constructor(private readonly tx: TransactionContext) {}

  private get repo() {
    return this.tx.manager.getRepository(KnowledgeChunk);
  }

  /**
   * `source_id` → `metadata.contentHash` của các chunk một loại nguồn (để bỏ qua nguồn không đổi); truyền `sourceIds`
   * để chỉ lấy các nguồn đó.
   */
  async findContentHashes(
    sourceType: KnowledgeSourceType,
    sourceIds?: readonly string[],
  ): Promise<Map<string, string>> {
    const rows: { source_id: string; hash: string | null }[] =
      await this.tx.manager.query(
        `SELECT DISTINCT ON (source_id) source_id, metadata->>'contentHash' AS hash
         FROM knowledge_chunks
         WHERE source_type = $1 AND ($2::uuid[] IS NULL OR source_id = ANY($2::uuid[]))
         ORDER BY source_id, created_at DESC`,
        [sourceType, sourceIds ? [...sourceIds] : null],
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

  /** Chunk `STYLE_GUIDE` gần câu hỏi nhất (phong cách đang hoạt động, khớp nhóm màu / chất liệu nếu có). */
  async searchStyleGuides(
    query: string,
    embedding: readonly number[],
    filter: StyleChunkFilter,
    limit: number,
  ): Promise<SimilarChunk[]> {
    await this.useStrictIterativeScan();
    const rows: RankedRow[] = await this.tx.manager.query(
      `WITH filtered AS (
         SELECT k.id
         FROM knowledge_chunks k
         JOIN design_styles s ON s.id = k.source_id AND s.is_active
         WHERE k.source_type = 'STYLE_GUIDE'
           AND ($5::text IS NULL OR k.metadata->'colorFamilies' ? $5)
           AND ($6::text IS NULL OR k.metadata->'materialFamilies' ? $6)
       ),
       ${HYBRID_RANKING}`,
      [
        query,
        toVectorLiteral(embedding),
        HYBRID_CANDIDATES,
        limit,
        filter.colorFamily ?? null,
        filter.materialFamily ?? null,
      ],
    );
    return rows.map(toSimilarChunk);
  }

  /** Chunk `PRODUCT` gần câu hỏi nhất, chỉ sản phẩm chọn được và khớp bộ lọc. */
  async searchProducts(
    query: string,
    embedding: readonly number[],
    filter: ProductChunkFilter,
    limit: number,
  ): Promise<SimilarChunk[]> {
    await this.useStrictIterativeScan();
    const rows: RankedRow[] = await this.tx.manager.query(
      `WITH filtered AS (
         SELECT k.id
         FROM knowledge_chunks k
         JOIN products p ON p.id = k.source_id AND p.status = 'ACTIVE'
         JOIN supplier_profiles sp ON sp.user_id = p.supplier_id AND sp.partnership_status = 'ACTIVE'
         JOIN product_categories c ON c.id = p.category_id
         WHERE k.source_type = 'PRODUCT'
           AND ($5::text IS NULL OR c.code = $5)
           AND ($6::text IS NULL OR EXISTS (
             SELECT 1 FROM product_styles ps JOIN design_styles ds ON ds.id = ps.style_id
             WHERE ps.product_id = p.id AND ds.code = $6))
           AND ($7::numeric IS NULL OR p.price >= $7::numeric)
           AND ($8::numeric IS NULL OR p.price <= $8::numeric)
           AND ($9::text IS NULL OR k.metadata->'colorFamilies' ? $9)
           AND ($10::text IS NULL OR k.metadata->'materialFamilies' ? $10)
           AND ($11::text IS NULL OR k.metadata->'roomTypes' ? $11)
           AND ($12::text IS NULL OR k.metadata->>'sizeClass' = $12)
           AND ($13::text IS NULL OR strpos(k.metadata->>'brandKey', $13) > 0)
       ),
       ${HYBRID_RANKING}`,
      [
        query,
        toVectorLiteral(embedding),
        HYBRID_CANDIDATES,
        limit,
        filter.categoryCode ?? null,
        filter.styleCode ?? null,
        filter.minPrice ?? null,
        filter.maxPrice ?? null,
        filter.colorFamily ?? null,
        filter.materialFamily ?? null,
        filter.roomType ?? null,
        filter.sizeClass ?? null,
        filter.brandKey ?? null,
      ],
    );
    return rows.map(toSimilarChunk);
  }

  /** Nhóm màu / chất liệu + embedding của chunk `PRODUCT` các sản phẩm (gợi ý combo chấm độ hài hòa). */
  async findProductFeatures(
    productIds: readonly string[],
  ): Promise<ProductChunkFeatures[]> {
    if (!productIds.length) return [];
    const rows: {
      source_id: string;
      metadata: KnowledgeChunkMetadata | null;
      embedding: string | null;
    }[] = await this.tx.manager.query(
      `SELECT DISTINCT ON (source_id) source_id, metadata, embedding::text AS embedding
       FROM knowledge_chunks
       WHERE source_type = 'PRODUCT' AND source_id = ANY($1::uuid[])
       ORDER BY source_id, created_at DESC`,
      [[...productIds]],
    );
    return rows.map((r) => ({
      productId: r.source_id,
      colorFamilies: r.metadata?.colorFamilies ?? [],
      materialFamilies: r.metadata?.materialFamilies ?? [],
      embedding: r.embedding ? (JSON.parse(r.embedding) as number[]) : null,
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

  /**
   * HNSW mặc định chỉ xét ~40 ứng viên rồi mới áp `WHERE`: lọc chặt có thể ra rất ít kết quả. Quét lặp (pgvector ≥ 0.8)
   * tìm tiếp đến khi đủ `LIMIT`, giữ đúng thứ tự khoảng cách. Chỉ có hiệu lực trong transaction hiện tại.
   */
  private async useStrictIterativeScan(): Promise<void> {
    await this.tx.manager.query(`SET LOCAL hnsw.iterative_scan = strict_order`);
  }
}

interface RankedRow {
  source_id: string;
  chunk_text: string;
  score: string | number;
}

function toSimilarChunk(r: RankedRow): SimilarChunk {
  return {
    sourceId: r.source_id,
    chunkText: r.chunk_text,
    score: Number(r.score),
  };
}
