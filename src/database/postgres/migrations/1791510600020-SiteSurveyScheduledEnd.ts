import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Lịch khảo sát Lead chốt có cả giờ kết thúc (`scheduled_end_at`), tách khỏi các khung khách đã đăng ký
 * (`proposed_slots` giữ nguyên sau khi chốt).
 * Dữ liệu cũ: lấy `endAt` của khung có `startAt` = `scheduled_at`; không khớp khung nào thì `scheduled_at` + 2 giờ.
 */
export class SiteSurveyScheduledEnd1791510600020 implements MigrationInterface {
  name = 'SiteSurveyScheduledEnd1791510600020';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "site_surveys" ADD COLUMN "scheduled_end_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(`
      UPDATE "site_surveys" s
      SET "scheduled_end_at" = COALESCE(
        (
          SELECT (slot ->> 'endAt')::timestamptz
          FROM jsonb_array_elements(s."proposed_slots") AS slot
          WHERE (slot ->> 'startAt')::timestamptz = s."scheduled_at"
            AND (slot ->> 'endAt')::timestamptz > s."scheduled_at"
          LIMIT 1
        ),
        s."scheduled_at" + interval '2 hours'
      )
      WHERE s."scheduled_at" IS NOT NULL
    `);
    await queryRunner.query(`
      ALTER TABLE "site_surveys" ADD CONSTRAINT "chk_site_surveys_scheduled_slot" CHECK (
        ("scheduled_at" IS NULL) = ("scheduled_end_at" IS NULL)
        AND ("scheduled_end_at" IS NULL OR "scheduled_end_at" > "scheduled_at")
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "site_surveys" DROP CONSTRAINT "chk_site_surveys_scheduled_slot"`,
    );
    await queryRunner.query(
      `ALTER TABLE "site_surveys" DROP COLUMN "scheduled_end_at"`,
    );
  }
}
