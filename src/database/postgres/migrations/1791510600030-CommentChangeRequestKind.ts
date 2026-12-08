import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `comments.system_kind` thêm `CHANGE_REQUEST`: lý do khách yêu cầu sửa bản thiết kế / đổi báo giá, ghi RESOLVED trên
 * version được trả về để Lead đọc trong tab Comments. Dữ liệu cũ giữ nguyên.
 */
export class CommentChangeRequestKind1791510600030 implements MigrationInterface {
  name = 'CommentChangeRequestKind1791510600030';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "comments" DROP CONSTRAINT "chk_comments_system_kind"`,
    );
    await queryRunner.query(
      `ALTER TABLE "comments" ADD CONSTRAINT "chk_comments_system_kind" CHECK ("system_kind" IN ('REOPEN_REASON', 'CHANGE_REQUEST'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "comments" WHERE "system_kind" = 'CHANGE_REQUEST'`,
    );
    await queryRunner.query(
      `ALTER TABLE "comments" DROP CONSTRAINT "chk_comments_system_kind"`,
    );
    await queryRunner.query(
      `ALTER TABLE "comments" ADD CONSTRAINT "chk_comments_system_kind" CHECK ("system_kind" IN ('REOPEN_REASON'))`,
    );
  }
}
