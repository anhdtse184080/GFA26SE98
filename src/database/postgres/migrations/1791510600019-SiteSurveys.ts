import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Khảo sát hiện trạng (DB_CONTEXT v12): customer đặt lịch, Lead đo diện tích từng tầng + chụp ảnh + liệt kê phòng,
 * customer xác nhận → hệ thống tạo (hoặc cập nhật) căn hộ và gắn vào dự án. Dự án tạo khi chưa có căn:
 * `projects.apartment_id` nullable.
 * Mỗi dự án tối đa một lượt khảo sát đang hiệu lực (partial unique, bỏ qua lượt CANCELLED).
 */
export class SiteSurveys1791510600019 implements MigrationInterface {
  name = 'SiteSurveys1791510600019';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "projects" ALTER COLUMN "apartment_id" DROP NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE "site_surveys" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "project_id" uuid NOT NULL,
        "requested_by" uuid NOT NULL,
        "status" character varying(20) NOT NULL DEFAULT 'REQUESTED',
        "proposed_slots" jsonb NOT NULL,
        "customer_note" character varying(1000),
        "scheduled_at" TIMESTAMP WITH TIME ZONE,
        "scheduled_by" uuid,
        "property_type" character varying(20) NOT NULL DEFAULT 'APARTMENT',
        "building_name" character varying(200) NOT NULL,
        "address" character varying(500) NOT NULL,
        "tower" character varying(50),
        "unit_no" character varying(50) NOT NULL,
        "floor_no" smallint,
        "layout_code" character varying(50),
        "bedroom_count" smallint,
        "bathroom_count" smallint,
        "measured_total_area" numeric(8,2),
        "lead_note" character varying(2000),
        "rejection_reason" character varying(1000),
        "cancel_reason" character varying(1000),
        "cancelled_by" uuid,
        "apartment_id" uuid,
        "submitted_at" TIMESTAMP WITH TIME ZONE,
        "confirmed_at" TIMESTAMP WITH TIME ZONE,
        "cancelled_at" TIMESTAMP WITH TIME ZONE,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_site_surveys" PRIMARY KEY ("id"),
        CONSTRAINT "chk_site_surveys_status" CHECK ("status" IN ('REQUESTED', 'SCHEDULED', 'SUBMITTED', 'CONFIRMED', 'REJECTED', 'CANCELLED')),
        CONSTRAINT "chk_site_surveys_property_type" CHECK ("property_type" IN ('APARTMENT', 'HOUSE')),
        CONSTRAINT "chk_site_surveys_bedroom_count" CHECK ("bedroom_count" >= 0),
        CONSTRAINT "chk_site_surveys_bathroom_count" CHECK ("bathroom_count" >= 0),
        CONSTRAINT "chk_site_surveys_measured_total_area" CHECK ("measured_total_area" > 0),
        CONSTRAINT "fk_site_surveys_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_site_surveys_requested_by" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_site_surveys_scheduled_by" FOREIGN KEY ("scheduled_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_site_surveys_cancelled_by" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_site_surveys_apartment_id" FOREIGN KEY ("apartment_id") REFERENCES "apartments"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_site_surveys_project_id" ON "site_surveys" ("project_id")`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX "uq_site_surveys_project_id_active" ON "site_surveys" ("project_id") WHERE "status" <> 'CANCELLED'`,
    );

    await queryRunner.query(`
      CREATE TABLE "site_survey_floors" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "survey_id" uuid NOT NULL,
        "level" integer NOT NULL,
        "name" character varying(100) NOT NULL,
        "floor_height_mm" integer NOT NULL DEFAULT 3000,
        "measured_area" numeric(8,2) NOT NULL,
        "note" character varying(1000),
        "rooms" jsonb NOT NULL DEFAULT '[]',
        "photos" jsonb NOT NULL DEFAULT '[]',
        CONSTRAINT "pk_site_survey_floors" PRIMARY KEY ("id"),
        CONSTRAINT "uq_site_survey_floors_survey_id_level" UNIQUE ("survey_id", "level"),
        CONSTRAINT "chk_site_survey_floors_floor_height_mm" CHECK ("floor_height_mm" > 0),
        CONSTRAINT "chk_site_survey_floors_measured_area" CHECK ("measured_area" > 0),
        CONSTRAINT "fk_site_survey_floors_survey_id" FOREIGN KEY ("survey_id") REFERENCES "site_surveys"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
  }

  /** Lỗi nếu còn dự án chưa có căn hộ (không khôi phục được NOT NULL). */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "site_survey_floors"`);
    await queryRunner.query(`DROP INDEX "uq_site_surveys_project_id_active"`);
    await queryRunner.query(`DROP INDEX "idx_site_surveys_project_id"`);
    await queryRunner.query(`DROP TABLE "site_surveys"`);
    await queryRunner.query(
      `ALTER TABLE "projects" ALTER COLUMN "apartment_id" SET NOT NULL`,
    );
  }
}
