import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Nhiều designer cho một dự án (DB_CONTEXT v9): `project_members` (Member; Lead vẫn là `projects.designer_id`),
 * `room_assignments` (mỗi phòng một người), `room_edit_drafts` (nháp theo phòng của một version RENDER_3D).
 * Index theo `project_id`, `design_version_id` dùng index của UQ (cột đầu).
 */
export class ProjectDesigners1791510600015 implements MigrationInterface {
  name = 'ProjectDesigners1791510600015';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "project_members" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "project_id" uuid NOT NULL,
        "designer_id" uuid NOT NULL,
        "added_by" uuid NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_project_members" PRIMARY KEY ("id"),
        CONSTRAINT "uq_project_members_project_id_designer_id" UNIQUE ("project_id", "designer_id"),
        CONSTRAINT "fk_project_members_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_project_members_designer_id" FOREIGN KEY ("designer_id") REFERENCES "designer_profiles"("user_id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_project_members_added_by" FOREIGN KEY ("added_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_project_members_designer_id" ON "project_members" ("designer_id")`,
    );

    await queryRunner.query(`
      CREATE TABLE "room_assignments" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "project_id" uuid NOT NULL,
        "room_id" uuid NOT NULL,
        "designer_id" uuid NOT NULL,
        "assigned_by" uuid NOT NULL,
        "created_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_room_assignments" PRIMARY KEY ("id"),
        CONSTRAINT "uq_room_assignments_project_id_room_id" UNIQUE ("project_id", "room_id"),
        CONSTRAINT "fk_room_assignments_project_id" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_room_assignments_room_id" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_room_assignments_designer_id" FOREIGN KEY ("designer_id") REFERENCES "designer_profiles"("user_id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_room_assignments_assigned_by" FOREIGN KEY ("assigned_by") REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "room_edit_drafts" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "design_version_id" uuid NOT NULL,
        "room_id" uuid NOT NULL,
        "designer_id" uuid NOT NULL,
        "changes" jsonb NOT NULL,
        "status" character varying(10) NOT NULL DEFAULT 'DRAFT',
        "updated_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "pk_room_edit_drafts" PRIMARY KEY ("id"),
        CONSTRAINT "uq_room_edit_drafts_design_version_id_room_id" UNIQUE ("design_version_id", "room_id"),
        CONSTRAINT "chk_room_edit_drafts_status" CHECK ("status" IN ('DRAFT', 'READY')),
        CONSTRAINT "fk_room_edit_drafts_design_version_id" FOREIGN KEY ("design_version_id") REFERENCES "design_versions"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_room_edit_drafts_room_id" FOREIGN KEY ("room_id") REFERENCES "rooms"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        CONSTRAINT "fk_room_edit_drafts_designer_id" FOREIGN KEY ("designer_id") REFERENCES "designer_profiles"("user_id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "room_edit_drafts"`);
    await queryRunner.query(`DROP TABLE "room_assignments"`);
    await queryRunner.query(`DROP INDEX "idx_project_members_designer_id"`);
    await queryRunner.query(`DROP TABLE "project_members"`);
  }
}
