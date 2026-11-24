import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Chat AI + RAG (DB_CONTEXT v20, §4.7): `prompt_templates`, `ai_generations`, `knowledge_chunks` (pgvector,
 * `VECTOR(1536)` + HNSW cosine), `ai_conversations`, `ai_messages`; FK `design_versions.source_generation_id`.
 * `ai_recommendations` chưa tạo (để dành tính năng combo / tối ưu chi phí). Số 023 dành cho `contact_inquiries` (v19).
 */
export class CreateAiTables1791510600024 implements MigrationInterface {
  name = 'CreateAiTables1791510600024';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS vector`);

    await queryRunner.query(`
      CREATE TABLE "prompt_templates" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "code" character varying(50) NOT NULL,
        "version" integer NOT NULL,
        "purpose" character varying(255) NOT NULL,
        "template" text NOT NULL,
        "variables" jsonb NOT NULL DEFAULT '[]',
        "model_provider" character varying(30) NOT NULL,
        "model_name" character varying(100) NOT NULL,
        "is_active" boolean NOT NULL DEFAULT false,
        "updated_by" uuid NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_prompt_templates" PRIMARY KEY ("id"),
        CONSTRAINT "uq_prompt_templates_code_version" UNIQUE ("code", "version"),
        CONSTRAINT "chk_prompt_templates_version" CHECK ("version" > 0),
        CONSTRAINT "fk_prompt_templates_updated_by" FOREIGN KEY ("updated_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    // Mỗi `code` tối đa 1 bản active.
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_prompt_templates_code_active" ON "prompt_templates" ("code") WHERE "is_active"`,
    );

    await queryRunner.query(`
      CREATE TABLE "ai_generations" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "project_id" uuid NOT NULL,
        "design_version_id" uuid,
        "requested_by" uuid NOT NULL,
        "prompt_template_id" uuid,
        "type" character varying(30) NOT NULL,
        "input" jsonb NOT NULL,
        "model_provider" character varying(30) NOT NULL,
        "model_name" character varying(100) NOT NULL,
        "model_params" jsonb,
        "output" jsonb,
        "status" character varying(10) NOT NULL,
        "error_message" text,
        "input_tokens" integer NOT NULL DEFAULT 0,
        "output_tokens" integer NOT NULL DEFAULT 0,
        "cost" numeric(12,6) NOT NULL DEFAULT 0,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "completed_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "pk_ai_generations" PRIMARY KEY ("id"),
        CONSTRAINT "chk_ai_generations_type" CHECK ("type" IN ('REQUIREMENT_ANALYSIS', 'STYLE_SUGGESTION', 'CONCEPT_IMAGE', 'MOODBOARD', 'LAYOUT', 'PRODUCT_VISUALIZATION', 'DESIGN_VARIATION', 'CHAT')),
        CONSTRAINT "chk_ai_generations_status" CHECK ("status" IN ('PENDING', 'SUCCESS', 'FAILED')),
        CONSTRAINT "chk_ai_generations_tokens" CHECK ("input_tokens" >= 0 AND "output_tokens" >= 0),
        CONSTRAINT "chk_ai_generations_cost" CHECK ("cost" >= 0),
        CONSTRAINT "fk_ai_generations_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_ai_generations_design_version_id" FOREIGN KEY ("design_version_id") REFERENCES "design_versions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_ai_generations_requested_by" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_ai_generations_prompt_template_id" FOREIGN KEY ("prompt_template_id") REFERENCES "prompt_templates"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ai_generations_project_id_created_at" ON "ai_generations" ("project_id", "created_at")`,
    );
    await queryRunner.query(`
      ALTER TABLE "design_versions"
        ADD CONSTRAINT "fk_design_versions_source_generation_id" FOREIGN KEY ("source_generation_id") REFERENCES "ai_generations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
    `);

    await queryRunner.query(`
      CREATE TABLE "knowledge_chunks" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "source_type" character varying(30) NOT NULL,
        "source_id" uuid NOT NULL,
        "project_id" uuid,
        "style_id" uuid,
        "room_type" character varying(20),
        "chunk_text" text NOT NULL,
        "embedding" vector(1536) NOT NULL,
        "metadata" jsonb,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_knowledge_chunks" PRIMARY KEY ("id"),
        CONSTRAINT "chk_knowledge_chunks_source_type" CHECK ("source_type" IN ('COMPLETED_PROJECT', 'PRODUCT', 'STYLE_GUIDE')),
        CONSTRAINT "chk_knowledge_chunks_room_type" CHECK ("room_type" IS NULL OR "room_type" IN ('LIVING_ROOM', 'BEDROOM', 'KITCHEN', 'DINING_ROOM', 'BATHROOM', 'WORKING_ROOM', 'BALCONY', 'OTHER')),
        CONSTRAINT "fk_knowledge_chunks_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_knowledge_chunks_style_id" FOREIGN KEY ("style_id") REFERENCES "design_styles"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_knowledge_chunks_source_type_source_id" ON "knowledge_chunks" ("source_type", "source_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_knowledge_chunks_embedding" ON "knowledge_chunks" USING hnsw ("embedding" vector_cosine_ops)`,
    );

    await queryRunner.query(`
      CREATE TABLE "ai_conversations" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "project_id" uuid NOT NULL,
        "created_by" uuid NOT NULL,
        "title" character varying(255),
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_ai_conversations" PRIMARY KEY ("id"),
        CONSTRAINT "fk_ai_conversations_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_ai_conversations_created_by" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ai_conversations_project_id_created_by_updated_at" ON "ai_conversations" ("project_id", "created_by", "updated_at")`,
    );

    await queryRunner.query(`
      CREATE TABLE "ai_messages" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "conversation_id" uuid NOT NULL,
        "role" character varying(10) NOT NULL,
        "content" text NOT NULL,
        "attachments" jsonb,
        "generation_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_ai_messages" PRIMARY KEY ("id"),
        CONSTRAINT "chk_ai_messages_role" CHECK ("role" IN ('USER', 'ASSISTANT')),
        CONSTRAINT "fk_ai_messages_conversation_id" FOREIGN KEY ("conversation_id") REFERENCES "ai_conversations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_ai_messages_generation_id" FOREIGN KEY ("generation_id") REFERENCES "ai_generations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_ai_messages_conversation_id_created_at" ON "ai_messages" ("conversation_id", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "ai_messages"`);
    await queryRunner.query(`DROP TABLE "ai_conversations"`);
    await queryRunner.query(`DROP TABLE "knowledge_chunks"`);
    await queryRunner.query(
      `ALTER TABLE "design_versions" DROP CONSTRAINT "fk_design_versions_source_generation_id"`,
    );
    await queryRunner.query(`DROP TABLE "ai_generations"`);
    await queryRunner.query(`DROP TABLE "prompt_templates"`);
    // Không DROP EXTENSION vector: có thể đang được dùng ngoài các bảng này.
  }
}
