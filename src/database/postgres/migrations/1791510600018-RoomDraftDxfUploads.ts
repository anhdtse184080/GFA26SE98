import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Member upload DXF theo phòng (DB_CONTEXT v12, §4.5 `room_edit_drafts`): file DXF gốc Member upload lần gần nhất
 * (`source_file_key`, `source_file_name`, chỉ để tra lại, không phải file của version). Thay đổi vị trí lưu trong
 * `changes.layoutChanges` (JSONB); nháp cũ được thêm mảng rỗng.
 */
export class RoomDraftDxfUploads1791510600018 implements MigrationInterface {
  name = 'RoomDraftDxfUploads1791510600018';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "room_edit_drafts"
        ADD "source_file_key" character varying(500),
        ADD "source_file_name" character varying(255)
    `);
    await queryRunner.query(`
      UPDATE "room_edit_drafts"
      SET "changes" = "changes" || '{"layoutChanges": []}'::jsonb
      WHERE NOT ("changes" ? 'layoutChanges')
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "room_edit_drafts"
      SET "changes" = "changes" - 'layoutChanges' - 'lastUpload'
    `);
    await queryRunner.query(`
      ALTER TABLE "room_edit_drafts"
        DROP COLUMN "source_file_name",
        DROP COLUMN "source_file_key"
    `);
  }
}
