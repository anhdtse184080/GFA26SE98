import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Báo giá tổng (DB_CONTEXT §4.6, Core 5): `quotations`, `quotation_items`.
 * `quotation_no` = `Q-<mã dự án>-<revision_no>` (UQ) nên `revision_no` duy nhất theo dự án mà không cần cột `project_id`.
 * `pdf_url` giữ theo thiết kế nhưng không dùng (PDF sinh lúc tải).
 */
export class CreateQuotations1791510600021 implements MigrationInterface {
  name = 'CreateQuotations1791510600021';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "quotations" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "design_version_id" uuid NOT NULL,
        "quotation_no" character varying(30) NOT NULL,
        "revision_no" integer NOT NULL,
        "products_subtotal" numeric(15,2) NOT NULL,
        "design_fee" numeric(15,2) NOT NULL,
        "total_amount" numeric(15,2) NOT NULL,
        "cost_breakdown" jsonb NOT NULL,
        "budget_min_snapshot" numeric(15,2) NOT NULL,
        "budget_max_snapshot" numeric(15,2) NOT NULL,
        "tolerance_percent_snapshot" numeric(5,2) NOT NULL,
        "within_budget" boolean NOT NULL,
        "status" character varying(20) NOT NULL,
        "valid_until" date,
        "pdf_url" character varying(500),
        "created_by" uuid NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "accepted_at" TIMESTAMP WITH TIME ZONE,
        CONSTRAINT "pk_quotations" PRIMARY KEY ("id"),
        CONSTRAINT "uq_quotations_quotation_no" UNIQUE ("quotation_no"),
        CONSTRAINT "chk_quotations_status" CHECK ("status" IN ('DRAFT', 'SENT', 'CHANGES_REQUESTED', 'ACCEPTED', 'EXPIRED')),
        CONSTRAINT "chk_quotations_revision_no" CHECK ("revision_no" >= 1),
        CONSTRAINT "fk_quotations_design_version_id" FOREIGN KEY ("design_version_id") REFERENCES "design_versions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_quotations_created_by" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_quotations_design_version_id" ON "quotations" ("design_version_id")`,
    );
    await queryRunner.query(`
      CREATE TABLE "quotation_items" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "quotation_id" uuid NOT NULL,
        "product_selection_id" uuid NOT NULL,
        "product_id" uuid NOT NULL,
        "supplier_id" uuid NOT NULL,
        "product_name_snapshot" character varying(255) NOT NULL,
        "cost_category" character varying(20) NOT NULL,
        "unit" character varying(10) NOT NULL,
        "quantity" numeric(12,2) NOT NULL,
        "unit_price" numeric(15,2) NOT NULL,
        "line_total" numeric(15,2) NOT NULL,
        CONSTRAINT "pk_quotation_items" PRIMARY KEY ("id"),
        CONSTRAINT "chk_quotation_items_cost_category" CHECK ("cost_category" IN ('FURNITURE', 'FINISHING', 'LIGHTING', 'DECOR', 'OTHER')),
        CONSTRAINT "chk_quotation_items_unit" CHECK ("unit" IN ('PIECE', 'SET', 'M2', 'M', 'LITER', 'KG')),
        CONSTRAINT "fk_quotation_items_quotation_id" FOREIGN KEY ("quotation_id") REFERENCES "quotations"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_quotation_items_product_selection_id" FOREIGN KEY ("product_selection_id") REFERENCES "product_selections"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_quotation_items_product_id" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_quotation_items_supplier_id" FOREIGN KEY ("supplier_id") REFERENCES "supplier_profiles"("user_id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_quotation_items_quotation_id" ON "quotation_items" ("quotation_id")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "quotation_items"`);
    await queryRunner.query(`DROP TABLE "quotations"`);
  }
}
