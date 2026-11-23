import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Chat 1-1 và gọi video (DB_CONTEXT v18, §4.8): `conversations`, `video_calls`, `messages`.
 * `messages` thay thiết kế cũ (chat theo dự án), chưa từng có migration nên tạo mới.
 */
export class CreateChat1791510600022 implements MigrationInterface {
  name = 'CreateChat1791510600022';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "conversations" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "user_a_id" uuid NOT NULL,
        "user_b_id" uuid NOT NULL,
        "user_a_last_read_at" TIMESTAMP WITH TIME ZONE,
        "user_b_last_read_at" TIMESTAMP WITH TIME ZONE,
        "last_message_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_conversations" PRIMARY KEY ("id"),
        CONSTRAINT "uq_conversations_user_a_id_user_b_id" UNIQUE ("user_a_id", "user_b_id"),
        CONSTRAINT "chk_conversations_user_order" CHECK ("user_a_id" < "user_b_id"),
        CONSTRAINT "fk_conversations_user_a_id" FOREIGN KEY ("user_a_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_conversations_user_b_id" FOREIGN KEY ("user_b_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_conversations_user_a_id_last_message_at" ON "conversations" ("user_a_id", "last_message_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_conversations_user_b_id_last_message_at" ON "conversations" ("user_b_id", "last_message_at")`,
    );

    await queryRunner.query(`
      CREATE TABLE "video_calls" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "conversation_id" uuid NOT NULL,
        "caller_id" uuid NOT NULL,
        "callee_id" uuid NOT NULL,
        "status" character varying(20) NOT NULL,
        "answered_at" TIMESTAMP WITH TIME ZONE,
        "ended_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_video_calls" PRIMARY KEY ("id"),
        CONSTRAINT "chk_video_calls_status" CHECK ("status" IN ('RINGING', 'ONGOING', 'ENDED', 'DECLINED', 'MISSED', 'CANCELLED')),
        CONSTRAINT "chk_video_calls_participants" CHECK ("caller_id" <> "callee_id"),
        CONSTRAINT "fk_video_calls_conversation_id" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_video_calls_caller_id" FOREIGN KEY ("caller_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_video_calls_callee_id" FOREIGN KEY ("callee_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_video_calls_conversation_id" ON "video_calls" ("conversation_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_video_calls_caller_id_status" ON "video_calls" ("caller_id", "status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_video_calls_callee_id_status" ON "video_calls" ("callee_id", "status")`,
    );

    await queryRunner.query(`
      CREATE TABLE "messages" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "conversation_id" uuid NOT NULL,
        "sender_id" uuid NOT NULL,
        "project_id" uuid,
        "design_version_id" uuid,
        "message_type" character varying(10) NOT NULL,
        "content" text NOT NULL,
        "attachment_url" character varying(500),
        "attachment_name" character varying(255),
        "attachment_mime_type" character varying(100),
        "attachment_size_bytes" bigint,
        "video_call_id" uuid,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_messages" PRIMARY KEY ("id"),
        CONSTRAINT "chk_messages_message_type" CHECK ("message_type" IN ('TEXT', 'FILE', 'SYSTEM')),
        CONSTRAINT "chk_messages_attachment" CHECK (("message_type" = 'FILE') = ("attachment_url" IS NOT NULL AND "attachment_name" IS NOT NULL AND "attachment_mime_type" IS NOT NULL AND "attachment_size_bytes" IS NOT NULL)),
        CONSTRAINT "chk_messages_attachment_size_bytes" CHECK ("attachment_size_bytes" IS NULL OR "attachment_size_bytes" >= 0),
        CONSTRAINT "fk_messages_conversation_id" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_messages_sender_id" FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_messages_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_messages_design_version_id" FOREIGN KEY ("design_version_id") REFERENCES "design_versions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_messages_video_call_id" FOREIGN KEY ("video_call_id") REFERENCES "video_calls"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_messages_conversation_id_created_at" ON "messages" ("conversation_id", "created_at")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_messages_video_call_id" ON "messages" ("video_call_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "messages"`);
    await queryRunner.query(`DROP TABLE "video_calls"`);
    await queryRunner.query(`DROP TABLE "conversations"`);
  }
}
