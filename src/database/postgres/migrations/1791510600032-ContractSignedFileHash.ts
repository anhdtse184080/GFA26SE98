import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * v25: `contracts.signed_file_hash` = SHA-256 của PDF đã ký do hệ thống sinh, để tự đối chiếu mỗi lần tải file đã ký.
 * Hợp đồng ký trước đó giữ null (không đối chiếu được).
 */
export class ContractSignedFileHash1791510600032 implements MigrationInterface {
  name = 'ContractSignedFileHash1791510600032';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "contracts" ADD "signed_file_hash" character varying(64)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "contracts" DROP COLUMN "signed_file_hash"`,
    );
  }
}
