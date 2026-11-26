import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Bỏ bước Staff `design-kickoff`: đợt cọc PAID → dự án tự `CONTRACT_PENDING → IN_DESIGN`. Chỉ chuyển dữ liệu: dự án
 * đang chờ kickoff (`REQUIREMENT_ANALYSIS`, đã có Lead) sang `IN_DESIGN`. Không đổi schema (`REQUIREMENT_ANALYSIS` giữ
 * trong CHECK, để dành cho AI phân tích yêu cầu).
 */
export class AutoStartDesignAfterDeposit1791510600027 implements MigrationInterface {
  name = 'AutoStartDesignAfterDeposit1791510600027';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE "projects" SET "status" = 'IN_DESIGN', "updated_at" = now()
       WHERE "status" = 'REQUIREMENT_ANALYSIS' AND "designer_id" IS NOT NULL`,
    );
  }

  public async down(): Promise<void> {
    // Không biết dòng nào trước đó ở REQUIREMENT_ANALYSIS: không hoàn tác dữ liệu.
  }
}
