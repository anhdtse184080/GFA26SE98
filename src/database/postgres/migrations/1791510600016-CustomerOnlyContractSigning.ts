import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Chỉ customer ký hợp đồng trong hệ thống (đại diện công ty ký sẵn trên PDF ngoài hệ thống):
 * - `contracts.esign_status` bỏ `AWAITING_COMPANY`.
 * - `contract_signatures` bỏ `signer_role`, mỗi hợp đồng tối đa 1 dòng (UQ `contract_id`).
 * - `otp_verifications.purpose` thêm `CONTRACT_SIGNING`.
 * Chưa có luồng ký trước migration này nên không có dữ liệu `AWAITING_COMPANY` / `COMPANY` cần chuyển.
 */
export class CustomerOnlyContractSigning1791510600016 implements MigrationInterface {
  name = 'CustomerOnlyContractSigning1791510600016';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "contracts" DROP CONSTRAINT "chk_contracts_esign_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "contracts" ADD CONSTRAINT "chk_contracts_esign_status" CHECK ("esign_status" IN ('NOT_SENT', 'AWAITING_CUSTOMER', 'SIGNED'))`,
    );

    await queryRunner.query(
      `ALTER TABLE "contract_signatures" DROP CONSTRAINT "uq_contract_signatures_contract_id_signer_role"`,
    );
    await queryRunner.query(
      `ALTER TABLE "contract_signatures" DROP CONSTRAINT "chk_contract_signatures_signer_role"`,
    );
    await queryRunner.query(
      `ALTER TABLE "contract_signatures" DROP COLUMN "signer_role"`,
    );
    await queryRunner.query(
      `ALTER TABLE "contract_signatures" ADD CONSTRAINT "uq_contract_signatures_contract_id" UNIQUE ("contract_id")`,
    );

    await queryRunner.query(
      `ALTER TABLE "otp_verifications" DROP CONSTRAINT "chk_otp_verifications_purpose"`,
    );
    await queryRunner.query(
      `ALTER TABLE "otp_verifications" ADD CONSTRAINT "chk_otp_verifications_purpose" CHECK ("purpose" IN ('ACCOUNT_ACTIVATION', 'PASSWORD_RESET', 'CONTRACT_SIGNING'))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "otp_verifications" WHERE "purpose" = 'CONTRACT_SIGNING'`,
    );
    await queryRunner.query(
      `ALTER TABLE "otp_verifications" DROP CONSTRAINT "chk_otp_verifications_purpose"`,
    );
    await queryRunner.query(
      `ALTER TABLE "otp_verifications" ADD CONSTRAINT "chk_otp_verifications_purpose" CHECK ("purpose" IN ('ACCOUNT_ACTIVATION', 'PASSWORD_RESET'))`,
    );

    await queryRunner.query(
      `ALTER TABLE "contract_signatures" DROP CONSTRAINT "uq_contract_signatures_contract_id"`,
    );
    await queryRunner.query(
      `ALTER TABLE "contract_signatures" ADD "signer_role" character varying(10) NOT NULL DEFAULT 'CUSTOMER'`,
    );
    await queryRunner.query(
      `ALTER TABLE "contract_signatures" ALTER COLUMN "signer_role" DROP DEFAULT`,
    );
    await queryRunner.query(
      `ALTER TABLE "contract_signatures" ADD CONSTRAINT "chk_contract_signatures_signer_role" CHECK ("signer_role" IN ('CUSTOMER', 'COMPANY'))`,
    );
    await queryRunner.query(
      `ALTER TABLE "contract_signatures" ADD CONSTRAINT "uq_contract_signatures_contract_id_signer_role" UNIQUE ("contract_id", "signer_role")`,
    );

    await queryRunner.query(
      `ALTER TABLE "contracts" DROP CONSTRAINT "chk_contracts_esign_status"`,
    );
    await queryRunner.query(
      `ALTER TABLE "contracts" ADD CONSTRAINT "chk_contracts_esign_status" CHECK ("esign_status" IN ('NOT_SENT', 'AWAITING_CUSTOMER', 'AWAITING_COMPANY', 'SIGNED'))`,
    );
  }
}
