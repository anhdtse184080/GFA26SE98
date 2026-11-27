import type { MigrationInterface, QueryRunner } from 'typeorm';

const GENERATION_TYPES_V20 = `'REQUIREMENT_ANALYSIS', 'STYLE_SUGGESTION', 'CONCEPT_IMAGE', 'MOODBOARD', 'LAYOUT', 'PRODUCT_VISUALIZATION', 'DESIGN_VARIATION', 'CHAT'`;

/**
 * AI gợi ý combo sản phẩm (DB_CONTEXT v22, §4.7): tạo `ai_recommendations`, FK `product_selections.recommendation_id`
 * (cột có từ migration 012), thêm `ai_generations.type = PRODUCT_RECOMMENDATION`.
 */
export class CreateAiRecommendations1791510600028 implements MigrationInterface {
  name = 'CreateAiRecommendations1791510600028';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "ai_recommendations" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "project_id" uuid NOT NULL,
        "design_version_id" uuid NOT NULL,
        "generation_id" uuid,
        "type" character varying(30) NOT NULL,
        "design_element_ids" uuid array NOT NULL,
        "constraints" jsonb NOT NULL,
        "candidates" jsonb NOT NULL,
        "accepted_candidate_index" smallint,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_ai_recommendations" PRIMARY KEY ("id"),
        CONSTRAINT "chk_ai_recommendations_type" CHECK ("type" IN ('PRODUCT_COMBO', 'ALTERNATIVE_PRODUCT', 'COST_OPTIMIZATION')),
        CONSTRAINT "chk_ai_recommendations_accepted_candidate_index" CHECK ("accepted_candidate_index" IS NULL OR "accepted_candidate_index" >= 0),
        CONSTRAINT "fk_ai_recommendations_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_ai_recommendations_design_version_id" FOREIGN KEY ("design_version_id") REFERENCES "design_versions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_ai_recommendations_generation_id" FOREIGN KEY ("generation_id") REFERENCES "ai_generations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ai_recommendations_design_version_id_created_at" ON "ai_recommendations" ("design_version_id", "created_at")`,
    );
    // Cột có sẵn, chưa dùng: dọn giá trị lạ (nếu có) trước khi thêm FK.
    await queryRunner.query(
      `UPDATE "product_selections" SET "recommendation_id" = NULL WHERE "recommendation_id" IS NOT NULL`,
    );
    await queryRunner.query(`
      ALTER TABLE "product_selections"
        ADD CONSTRAINT "fk_product_selections_recommendation_id" FOREIGN KEY ("recommendation_id") REFERENCES "ai_recommendations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
    `);
    await queryRunner.query(
      `ALTER TABLE "ai_generations" DROP CONSTRAINT "chk_ai_generations_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_generations" ADD CONSTRAINT "chk_ai_generations_type" CHECK ("type" IN (${GENERATION_TYPES_V20}, 'PRODUCT_RECOMMENDATION'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "ai_generations" DROP CONSTRAINT "chk_ai_generations_type"`,
    );
    await queryRunner.query(
      `ALTER TABLE "product_selections" DROP CONSTRAINT "fk_product_selections_recommendation_id"`,
    );
    await queryRunner.query(
      `UPDATE "product_selections" SET "recommendation_id" = NULL WHERE "recommendation_id" IS NOT NULL`,
    );
    await queryRunner.query(`DROP TABLE "ai_recommendations"`);
    await queryRunner.query(
      `DELETE FROM "ai_generations" WHERE "type" = 'PRODUCT_RECOMMENDATION'`,
    );
    await queryRunner.query(
      `ALTER TABLE "ai_generations" ADD CONSTRAINT "chk_ai_generations_type" CHECK ("type" IN (${GENERATION_TYPES_V20}))`,
    );
  }
}
