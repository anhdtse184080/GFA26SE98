import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Yêu cầu liên hệ từ form công khai (DB_CONTEXT v19): `contact_inquiries`. */
export class CreateContactInquiries1791510600023 implements MigrationInterface {
  name = 'CreateContactInquiries1791510600023';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "contact_inquiries" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "full_name" character varying(100) NOT NULL,
        "email" character varying(255) NOT NULL,
        "phone" character varying(20),
        "topic" character varying(20) NOT NULL,
        "property_type" character varying(20),
        "message" text NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'NEW',
        "assignee_id" uuid,
        "staff_note" text,
        "handled_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_contact_inquiries" PRIMARY KEY ("id"),
        CONSTRAINT "chk_contact_inquiries_status" CHECK ("status" IN ('NEW', 'IN_PROGRESS', 'RESOLVED', 'SPAM')),
        CONSTRAINT "chk_contact_inquiries_topic" CHECK ("topic" IN ('NEW_PROJECT', 'CONSULTATION', 'PARTNERSHIP', 'SUPPORT', 'OTHER')),
        CONSTRAINT "chk_contact_inquiries_property_type" CHECK ("property_type" IS NULL OR "property_type" IN ('APARTMENT', 'HOUSE')),
        CONSTRAINT "fk_contact_inquiries_assignee_id" FOREIGN KEY ("assignee_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_contact_inquiries_status_created_at" ON "contact_inquiries" ("status", "created_at")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX "public"."idx_contact_inquiries_status_created_at"`,
    );
    await queryRunner.query(`DROP TABLE "contact_inquiries"`);
  }
}
