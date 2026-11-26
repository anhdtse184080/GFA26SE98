import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * v21: tìm lai cho RAG (`knowledge_chunks`).
 * - `embedding` 1536 → 768 chiều (vector khác số chiều không ép kiểu được nên xóa hết chunk; chạy lại `npm run ai:index`).
 * - Extension `pg_search` (ParadeDB) + index BM25 trên `chunk_text`: tokenizer `unicode_words`, bỏ dấu
 *   (`ascii_folding`) để "go oc cho" khớp "gỗ óc chó". Cần image ParadeDB và `shared_preload_libraries` có `pg_search`
 *   (docker-compose.yml). Không thêm bảng / cột.
 */
export class HybridKnowledgeSearch1791510600026 implements MigrationInterface {
  name = 'HybridKnowledgeSearch1791510600026';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DELETE FROM "knowledge_chunks"`);
    await queryRunner.query(`DROP INDEX "idx_knowledge_chunks_embedding"`);
    await queryRunner.query(
      `ALTER TABLE "knowledge_chunks" ALTER COLUMN "embedding" TYPE vector(768)`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_knowledge_chunks_embedding" ON "knowledge_chunks" USING hnsw ("embedding" vector_cosine_ops)`,
    );
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS pg_search`);
    await queryRunner.query(
      `CREATE INDEX "idx_knowledge_chunks_bm25" ON "knowledge_chunks"
       USING bm25 ("id", ("chunk_text"::pdb.unicode_words('ascii_folding=true')))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX "idx_knowledge_chunks_bm25"`);
    await queryRunner.query(`DELETE FROM "knowledge_chunks"`);
    await queryRunner.query(`DROP INDEX "idx_knowledge_chunks_embedding"`);
    await queryRunner.query(
      `ALTER TABLE "knowledge_chunks" ALTER COLUMN "embedding" TYPE vector(1536)`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_knowledge_chunks_embedding" ON "knowledge_chunks" USING hnsw ("embedding" vector_cosine_ops)`,
    );
  }
}
