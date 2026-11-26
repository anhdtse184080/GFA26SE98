import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bỏ số phòng ngủ / WC khỏi khảo sát: `apartments.bedroom_count`, `bathroom_count` cho phép null (căn mới = null),
 * giữ check `>= 0`. Cột ở `site_surveys` vốn đã nullable.
 */
export class ApartmentRoomCountsNullable1791510600025 implements MigrationInterface {
  name = 'ApartmentRoomCountsNullable1791510600025';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "apartments" ALTER COLUMN "bedroom_count" DROP NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "apartments" ALTER COLUMN "bathroom_count" DROP NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "apartments" SET "bedroom_count" = 0 WHERE "bedroom_count" IS NULL`,
    );
    await queryRunner.query(
      `UPDATE "apartments" SET "bathroom_count" = 0 WHERE "bathroom_count" IS NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "apartments" ALTER COLUMN "bedroom_count" SET NOT NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "apartments" ALTER COLUMN "bathroom_count" SET NOT NULL`,
    );
  }
}
