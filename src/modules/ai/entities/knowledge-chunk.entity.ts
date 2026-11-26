import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  type Relation,
} from 'typeorm';
import { EMBEDDING_DIMENSIONS } from '../../../common/ports/text-embedder.js';
import { sqlIn } from '../../../database/postgres/sql-check.js';
import {
  ROOM_TYPES,
  type RoomType,
} from '../../apartments/entities/room.entity.js';
import { DesignStyle } from '../../design-styles/entities/design-style.entity.js';
import { Project } from '../../projects/entities/project.entity.js';

export const KNOWLEDGE_SOURCE_TYPES = [
  'COMPLETED_PROJECT',
  'PRODUCT',
  'STYLE_GUIDE',
] as const;
export type KnowledgeSourceType = (typeof KNOWLEDGE_SOURCE_TYPES)[number];

/**
 * Nhóm thuộc tính chuẩn để lọc trước khi tìm (v21). Nhãn + từ đồng nghĩa ở `ai-knowledge/attribute-dictionary.md`;
 * mã trong file phải thuộc các danh sách này.
 */
export const COLOR_FAMILIES = [
  'WHITE',
  'BLACK',
  'GRAY',
  'BEIGE',
  'BROWN',
  'BLUE',
  'GREEN',
  'RED',
  'YELLOW',
  'ORANGE',
  'PINK',
  'PURPLE',
] as const;
export type ColorFamily = (typeof COLOR_FAMILIES)[number];

export const MATERIAL_FAMILIES = [
  'WOOD',
  'METAL',
  'FABRIC',
  'LEATHER',
  'GLASS',
  'STONE',
  'PLASTIC',
  'RATTAN',
  'CERAMIC',
] as const;
export type MaterialFamily = (typeof MATERIAL_FAMILIES)[number];

/** Cỡ so với ngưỡng của danh mục (`SIZE_THRESHOLDS` trong file từ điển). */
export const SIZE_CLASSES = ['SMALL', 'MEDIUM', 'LARGE'] as const;
export type SizeClass = (typeof SIZE_CLASSES)[number];
export const SIZE_CLASS_LABELS: Readonly<Record<SizeClass, string>> = {
  SMALL: 'cỡ nhỏ',
  MEDIUM: 'cỡ vừa',
  LARGE: 'cỡ lớn',
};

/** Lần gọi LLM làm giàu chunk sản phẩm (chỉ ghi ở đây + log, không ghi `ai_generations`). */
export interface KnowledgeChunkEnrichment {
  promptVersion: number;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

/**
 * `knowledge_chunks.metadata`. `contentHash` = SHA-256 của đầu vào tạo chunk (văn bản nguồn, model / số chiều embedding,
 * từ điển, prompt làm giàu): không đổi → không embed lại. Hash tiền tố `unenriched:` = làm giàu lỗi, lần index sau thử lại.
 */
export interface KnowledgeChunkMetadata {
  contentHash: string;
  embeddingModel: string;
  /** Chunk `PRODUCT`: để lọc khi tìm. */
  categoryCode?: string;
  styleCodes?: string[];
  /** Chunk `STYLE_GUIDE`. */
  styleCode?: string;
  /** Nhóm thuộc tính theo từ điển (sản phẩm: cả 5; phong cách: màu, chất liệu). */
  colorFamilies?: ColorFamily[];
  materialFamilies?: MaterialFamily[];
  roomTypes?: RoomType[];
  sizeClass?: SizeClass;
  /** Thương hiệu viết thường, bỏ dấu (lọc theo chuỗi con). */
  brandKey?: string;
  enrichment?: KnowledgeChunkEnrichment;
}

/**
 * Kho tri thức RAG (DB_CONTEXT §4.7): mỗi dòng một đoạn văn bản kèm embedding (pgvector, HNSW cosine) và index BM25
 * trên `chunk_text` (pg_search, v21; index tạo bằng migration, không khai báo ở đây).
 * `source_id` đa hình theo `source_type` (không FK). `embedding` không nạp mặc định (`select: false`).
 */
@Entity({ name: 'knowledge_chunks' })
@Index('idx_knowledge_chunks_source_type_source_id', ['sourceType', 'sourceId'])
@Check(
  'chk_knowledge_chunks_source_type',
  sqlIn('source_type', KNOWLEDGE_SOURCE_TYPES),
)
@Check(
  'chk_knowledge_chunks_room_type',
  `"room_type" IS NULL OR ${sqlIn('room_type', ROOM_TYPES)}`,
)
export class KnowledgeChunk {
  @PrimaryGeneratedColumn('uuid', {
    primaryKeyConstraintName: 'pk_knowledge_chunks',
  })
  id: string;

  @Column({ name: 'source_type', type: 'varchar', length: 30 })
  sourceType: KnowledgeSourceType;

  @Column({ name: 'source_id', type: 'uuid' })
  sourceId: string;

  @Column({ name: 'project_id', type: 'uuid', nullable: true })
  projectId: string | null;

  @ManyToOne(() => Project, { nullable: true })
  @JoinColumn({
    name: 'project_id',
    foreignKeyConstraintName: 'fk_knowledge_chunks_project_id',
  })
  project?: Relation<Project> | null;

  @Column({ name: 'style_id', type: 'uuid', nullable: true })
  styleId: string | null;

  @ManyToOne(() => DesignStyle, { nullable: true })
  @JoinColumn({
    name: 'style_id',
    foreignKeyConstraintName: 'fk_knowledge_chunks_style_id',
  })
  style?: Relation<DesignStyle> | null;

  @Column({ name: 'room_type', type: 'varchar', length: 20, nullable: true })
  roomType: RoomType | null;

  @Column({ name: 'chunk_text', type: 'text' })
  chunkText: string;

  @Column({
    name: 'embedding',
    type: 'vector',
    length: EMBEDDING_DIMENSIONS,
    select: false,
  })
  embedding?: number[];

  @Column({ name: 'metadata', type: 'jsonb', nullable: true })
  metadata: KnowledgeChunkMetadata | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
