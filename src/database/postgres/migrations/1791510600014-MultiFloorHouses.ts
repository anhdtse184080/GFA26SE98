import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Nhà nhiều tầng (DB_CONTEXT v8): `apartments.property_type`, bảng `floors`, cột `floor_id` ở `rooms`,
 * `design_elements`, `comments`, `design_assets`; `design_versions.scene_json` theo tầng
 * `{ floors: [{ floorId, scene }] }`, cửa trong scene có `wallKind` / `wallIndex` (thay `onWall`).
 * Dữ liệu cũ: mỗi căn có sẵn Tầng 1 (level 1), mọi bản vẽ / món / comment / file cũ thuộc tầng đó.
 * Khóa nhận lại món đổi thành `(floor_id, dxf_handle)`: UQ `(design_version_id, floor_id, dxf_handle)`.
 * `floors(apartment_id)` dùng index của UQ (cột đầu), không tạo index riêng.
 * `down`: scene_json lấy tầng thấp nhất; handle trùng giữa các tầng (ở tầng khác tầng thấp nhất) bị xóa handle
 * để khôi phục UQ cũ. Dữ liệu tầng khác vẫn giữ món nhưng mất scene.
 */
export class MultiFloorHouses1791510600014 implements MigrationInterface {
  name = 'MultiFloorHouses1791510600014';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "apartments"
        ADD "property_type" character varying(20) NOT NULL DEFAULT 'APARTMENT',
        ADD CONSTRAINT "chk_apartments_property_type" CHECK ("property_type" IN ('APARTMENT', 'HOUSE'))
    `);

    await queryRunner.query(`
      CREATE TABLE "floors" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "apartment_id" uuid NOT NULL,
        "level" integer NOT NULL,
        "name" character varying(100) NOT NULL,
        "floor_height_mm" integer NOT NULL DEFAULT 3000,
        CONSTRAINT "pk_floors" PRIMARY KEY ("id"),
        CONSTRAINT "uq_floors_apartment_id_level" UNIQUE ("apartment_id", "level"),
        CONSTRAINT "chk_floors_floor_height_mm" CHECK ("floor_height_mm" > 0),
        CONSTRAINT "fk_floors_apartment_id" FOREIGN KEY ("apartment_id") REFERENCES "apartments"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(`
      INSERT INTO "floors" ("apartment_id", "level", "name")
      SELECT "id", 1, 'Tầng 1' FROM "apartments"
    `);

    // ----- rooms.floor_id -----
    await queryRunner.query(`ALTER TABLE "rooms" ADD "floor_id" uuid`);
    await queryRunner.query(`
      UPDATE "rooms" r SET "floor_id" = f."id"
      FROM "floors" f WHERE f."apartment_id" = r."apartment_id" AND f."level" = 1
    `);
    await queryRunner.query(`
      ALTER TABLE "rooms"
        ALTER COLUMN "floor_id" SET NOT NULL,
        ADD CONSTRAINT "fk_rooms_floor_id" FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_rooms_floor_id" ON "rooms" ("floor_id")`,
    );

    // ----- design_elements.floor_id + UQ mới -----
    await queryRunner.query(
      `ALTER TABLE "design_elements" ADD "floor_id" uuid`,
    );
    await queryRunner.query(`
      UPDATE "design_elements" e SET "floor_id" = f."id"
      FROM "design_versions" v
      JOIN "projects" p ON p."id" = v."project_id"
      JOIN "floors" f ON f."apartment_id" = p."apartment_id" AND f."level" = 1
      WHERE v."id" = e."design_version_id"
    `);
    await queryRunner.query(`
      ALTER TABLE "design_elements"
        ALTER COLUMN "floor_id" SET NOT NULL,
        ADD CONSTRAINT "fk_design_elements_floor_id" FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON DELETE NO ACTION ON UPDATE NO ACTION,
        DROP CONSTRAINT "uq_design_elements_design_version_id_dxf_handle",
        ADD CONSTRAINT "uq_design_elements_design_version_id_floor_id_dxf_handle" UNIQUE ("design_version_id", "floor_id", "dxf_handle")
    `);

    // ----- comments.floor_id: theo món / ghim → tầng 1; comment chung → null; câu trả lời theo comment gốc -----
    await queryRunner.query(`
      ALTER TABLE "comments"
        ADD "floor_id" uuid,
        ADD CONSTRAINT "fk_comments_floor_id" FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
    `);
    await queryRunner.query(`
      UPDATE "comments" c SET "floor_id" = f."id"
      FROM "design_versions" v
      JOIN "projects" p ON p."id" = v."project_id"
      JOIN "floors" f ON f."apartment_id" = p."apartment_id" AND f."level" = 1
      WHERE v."id" = c."design_version_id"
        AND c."parent_comment_id" IS NULL
        AND (c."design_element_id" IS NOT NULL OR c."pin_position" IS NOT NULL)
    `);
    await queryRunner.query(`
      UPDATE "comments" c SET "floor_id" = root."floor_id"
      FROM "comments" root
      WHERE root."id" = c."parent_comment_id"
    `);

    // ----- design_assets.floor_id: file bản vẽ của version → tầng 1 -----
    await queryRunner.query(`
      ALTER TABLE "design_assets"
        ADD "floor_id" uuid,
        ADD CONSTRAINT "fk_design_assets_floor_id" FOREIGN KEY ("floor_id") REFERENCES "floors"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_design_assets_floor_id" ON "design_assets" ("floor_id")`,
    );
    await queryRunner.query(`
      UPDATE "design_assets" a SET "floor_id" = f."id"
      FROM "projects" p
      JOIN "floors" f ON f."apartment_id" = p."apartment_id" AND f."level" = 1
      WHERE p."id" = a."project_id"
        AND a."asset_type" = 'DRAWING_2D'
        AND a."design_version_id" IS NOT NULL
    `);

    // ----- scene_json → theo tầng; cửa: onWall → wallKind / wallIndex (không tính lại được, để null) -----
    const rows = (await queryRunner.query(`
      SELECT v."id", v."scene_json" AS "scene", f."id" AS "floor_id"
      FROM "design_versions" v
      JOIN "projects" p ON p."id" = v."project_id"
      JOIN "floors" f ON f."apartment_id" = p."apartment_id" AND f."level" = 1
      WHERE v."scene_json" IS NOT NULL
    `)) as { id: string; scene: Record<string, unknown>; floor_id: string }[];
    for (const row of rows) {
      if (Array.isArray(row.scene.floors)) continue; // đã ở dạng mới
      const openings = Array.isArray(row.scene.openings)
        ? (row.scene.openings as Record<string, unknown>[]).map(
            ({ onWall: _onWall, ...o }) => ({
              ...o,
              wallKind: null,
              wallIndex: null,
            }),
          )
        : [];
      const scene = { ...row.scene, openings };
      await queryRunner.query(
        `UPDATE "design_versions" SET "scene_json" = $1::jsonb WHERE "id" = $2`,
        [
          JSON.stringify({ floors: [{ floorId: row.floor_id, scene }] }),
          row.id,
        ],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // ----- scene_json: tầng thấp nhất (đã xếp theo level) → dạng cũ -----
    const rows = (await queryRunner.query(`
      SELECT "id", "scene_json" AS "scene" FROM "design_versions" WHERE "scene_json" IS NOT NULL
    `)) as { id: string; scene: Record<string, unknown> }[];
    for (const row of rows) {
      const floors = row.scene.floors;
      if (!Array.isArray(floors)) continue;
      const first = (floors[0] as { scene?: Record<string, unknown> })?.scene;
      const scene = first
        ? {
            ...first,
            openings: ((first.openings ?? []) as Record<string, unknown>[]).map(
              ({ wallKind, wallIndex: _wallIndex, ...o }) => ({
                ...o,
                onWall: wallKind !== null && wallKind !== undefined,
              }),
            ),
          }
        : null;
      await queryRunner.query(
        `UPDATE "design_versions" SET "scene_json" = $1::jsonb WHERE "id" = $2`,
        [scene === null ? null : JSON.stringify(scene), row.id],
      );
    }

    await queryRunner.query(`DROP INDEX "idx_design_assets_floor_id"`);
    await queryRunner.query(`
      ALTER TABLE "design_assets"
        DROP CONSTRAINT "fk_design_assets_floor_id",
        DROP COLUMN "floor_id"
    `);
    await queryRunner.query(`
      ALTER TABLE "comments"
        DROP CONSTRAINT "fk_comments_floor_id",
        DROP COLUMN "floor_id"
    `);

    // handle trùng giữa các tầng trong cùng version: giữ ở tầng thấp nhất, các tầng khác bỏ handle
    await queryRunner.query(`
      UPDATE "design_elements" e SET "dxf_handle" = NULL
      FROM (
        SELECT e2."id",
               ROW_NUMBER() OVER (
                 PARTITION BY e2."design_version_id", e2."dxf_handle"
                 ORDER BY f."level", e2."id"
               ) AS rn
        FROM "design_elements" e2
        JOIN "floors" f ON f."id" = e2."floor_id"
        WHERE e2."dxf_handle" IS NOT NULL
      ) d
      WHERE d."id" = e."id" AND d.rn > 1
    `);
    await queryRunner.query(`
      ALTER TABLE "design_elements"
        DROP CONSTRAINT "uq_design_elements_design_version_id_floor_id_dxf_handle",
        ADD CONSTRAINT "uq_design_elements_design_version_id_dxf_handle" UNIQUE ("design_version_id", "dxf_handle"),
        DROP CONSTRAINT "fk_design_elements_floor_id",
        DROP COLUMN "floor_id"
    `);

    await queryRunner.query(`DROP INDEX "idx_rooms_floor_id"`);
    await queryRunner.query(`
      ALTER TABLE "rooms"
        DROP CONSTRAINT "fk_rooms_floor_id",
        DROP COLUMN "floor_id"
    `);
    await queryRunner.query(`DROP TABLE "floors"`);
    await queryRunner.query(`
      ALTER TABLE "apartments"
        DROP CONSTRAINT "chk_apartments_property_type",
        DROP COLUMN "property_type"
    `);
  }
}
