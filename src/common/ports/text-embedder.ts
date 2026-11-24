export const TEXT_EMBEDDER = Symbol('TEXT_EMBEDDER');

/** Số chiều vector, khớp cột `knowledge_chunks.embedding VECTOR(1536)`. */
export const EMBEDDING_DIMENSIONS = 1536;

/**
 * Sinh embedding cho RAG (OpenAI `text-embedding-3-small`, 1536 chiều). Đổi provider thì giữ đúng
 * `EMBEDDING_DIMENSIONS` và chạy lại `npm run ai:index`. Lỗi → ném `Error` thường.
 */
export interface TextEmbedder {
  readonly modelName: string;
  isConfigured(): boolean;
  /** Một vector cho mỗi text, cùng thứ tự. */
  embed(texts: readonly string[]): Promise<number[][]>;
}
