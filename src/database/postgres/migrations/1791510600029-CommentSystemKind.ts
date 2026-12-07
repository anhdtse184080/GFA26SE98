import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * `comments.system_kind`: comment do hệ thống ghi thay người dùng. `REOPEN_REASON` = lý do khách mở lại bản mặt bằng
 * (ghi RESOLVED trên bản 2D mới, không chặn duyệt). Comment người dùng viết = NULL. Không suy được từ dữ liệu version
 * (bản `LAYOUT_2D` + `EDIT` cũng do Lead gộp nháp phòng không kèm DXF) nên lưu cột. Dữ liệu cũ giữ NULL.
 */
export class CommentSystemKind1791510600029 implements MigrationInterface {
  name = 'CommentSystemKind1791510600029';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "comments" ADD COLUMN "system_kind" varchar(30) NULL`,
    );
    await queryRunner.query(
      `ALTER TABLE "comments" ADD CONSTRAINT "chk_comments_system_kind" CHECK ("system_kind" IN ('REOPEN_REASON'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "comments" DROP CONSTRAINT "chk_comments_system_kind"`,
    );
    await queryRunner.query(`ALTER TABLE "comments" DROP COLUMN "system_kind"`);
  }
}
