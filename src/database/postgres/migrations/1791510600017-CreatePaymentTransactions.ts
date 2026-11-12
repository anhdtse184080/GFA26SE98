import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Giao dịch thanh toán qua cổng (DB_CONTEXT v11 §4.4): `payment_transactions`.
 * UQ(gateway, gateway_txn_ref): mã đơn (PayOS `orderCode`) duy nhất theo cổng; NULL không bị ràng buộc.
 */
export class CreatePaymentTransactions1791510600017 implements MigrationInterface {
  name = 'CreatePaymentTransactions1791510600017';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "payment_transactions" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "milestone_id" uuid NOT NULL,
        "type" character varying(20) NOT NULL,
        "amount" numeric(15,2) NOT NULL,
        "payer_id" uuid,
        "gateway" character varying(20) NOT NULL,
        "gateway_txn_ref" character varying(50),
        "status" character varying(20) NOT NULL DEFAULT 'PENDING',
        "note" text,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "completed_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "pk_payment_transactions" PRIMARY KEY ("id"),
        CONSTRAINT "uq_payment_transactions_gateway_txn_ref" UNIQUE ("gateway", "gateway_txn_ref"),
        CONSTRAINT "chk_payment_transactions_type" CHECK ("type" IN ('PAYMENT', 'REFUND')),
        CONSTRAINT "chk_payment_transactions_gateway" CHECK ("gateway" IN ('VNPAY', 'PAYOS', 'BANK_TRANSFER')),
        CONSTRAINT "chk_payment_transactions_status" CHECK ("status" IN ('PENDING', 'SUCCESS', 'FAILED')),
        CONSTRAINT "chk_payment_transactions_amount" CHECK ("amount" > 0),
        CONSTRAINT "fk_payment_transactions_milestone_id" FOREIGN KEY ("milestone_id") REFERENCES "payment_milestones"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_payment_transactions_payer_id" FOREIGN KEY ("payer_id") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_payment_transactions_milestone_id" ON "payment_transactions" ("milestone_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_payment_transactions_payer_id" ON "payment_transactions" ("payer_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "payment_transactions"`);
  }
}
