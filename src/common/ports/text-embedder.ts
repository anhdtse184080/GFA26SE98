export const TEXT_EMBEDDER = Symbol('TEXT_EMBEDDER');

/** Số chiều vector, khớp cột `knowledge_chunks.embedding VECTOR(768)` (v21; trước là 1536). */
export const EMBEDDING_DIMENSIONS = 768;

/**
 * Sinh embedding cho RAG (OpenAI `text-embedding-3-small`, rút gọn còn 768 chiều qua tham số `dimensions`). Đổi provider
 * / số chiều thì giữ đúng `EMBEDDING_DIMENSIONS`, thêm migration đổi cột và chạy lại `npm run ai:index`.
 * Lỗi → ném `Error` thường.
 */
export interface TextEmbedder {
  readonly modelName: string;
  isConfigured(): boolean;
  /** Một vector cho mỗi text, cùng thứ tự. */
  embed(texts: readonly string[]): Promise<number[][]>;
}
