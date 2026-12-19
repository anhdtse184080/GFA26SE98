import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * v24: `comments.system_kind` thêm `OVER_BUDGET_REASON`: lý do Lead gửi bản RENDER_3D vượt hạn mức ngân sách, ghi
 * RESOLVED trên bản đó để khách đọc trong tab Comments. Không thêm bảng / cột; dữ liệu cũ giữ nguyên.
 */
export class CommentOverBudgetReasonKind1791510600031 implements MigrationInterface {
  name = 'CommentOverBudgetReasonKind1791510600031';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "comments" DROP CONSTRAINT "chk_comments_system_kind"`,
    );
    await queryRunner.query(
      `ALTER TABLE "comments" ADD CONSTRAINT "chk_comments_system_kind" CHECK ("system_kind" IN ('REOPEN_REASON', 'CHANGE_REQUEST', 'OVER_BUDGET_REASON'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "comments" WHERE "system_kind" = 'OVER_BUDGET_REASON'`,
    );
    await queryRunner.query(
      `ALTER TABLE "comments" DROP CONSTRAINT "chk_comments_system_kind"`,
    );
    await queryRunner.query(
      `ALTER TABLE "comments" ADD CONSTRAINT "chk_comments_system_kind" CHECK ("system_kind" IN ('REOPEN_REASON', 'CHANGE_REQUEST'))`,
    );
  }
}
