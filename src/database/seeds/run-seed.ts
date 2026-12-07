// Chạy: `npm run seed` (trên bản build trong dist/). Chạy lại nhiều lần không tạo trùng.
// `npm run seed:dev` (cờ `--dev`): thêm dữ liệu dev (căn, tầng, dự án IN_DESIGN, sản phẩm + model 3D); chặn khi NODE_ENV=production.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../../app.module.js';
import { DesignProductsService } from '../../modules/designs/design-products.service.js';
import { DesignUploadsService } from '../../modules/designs/design-uploads.service.js';
import { ProductsService } from '../../modules/products/products.service.js';
import { validateEnv } from '../../config/env.validation.js';
import { BcryptPasswordHasher } from '../../infrastructure/bcrypt-password-hasher.js';
import {
  buildTypeOrmOptions,
  ENTITIES_GLOB,
} from '../postgres/typeorm-options.js';
import {
  DEV_TEAM_PROJECT_CODE,
  seedDatabase,
  seedDevData,
  seedDevDrawing,
  seedDevModels,
} from './seed.js';

try {
  process.loadEnvFile();
} catch {
  // Không có file .env: dùng biến môi trường sẵn có của process.
}

const env = validateEnv(process.env);
const isProduction = env.NODE_ENV === 'production';
const withDevData = process.argv.includes('--dev');
/** Production mặc định chỉ tạo Admin; `SEED_DEMO_ACCOUNTS=true` bật 4 tài khoản demo cho bản public. */
const skipDemoAccounts = isProduction && !env.SEED_DEMO_ACCOUNTS;
if (withDevData && isProduction) {
  console.error('[seed] NODE_ENV=production: không chạy seed:dev');
  process.exit(1);
}
const dataSource = new DataSource({
  ...buildTypeOrmOptions(env),
  entities: [ENTITIES_GLOB],
});

await dataSource.initialize();
try {
  const result = await seedDatabase(
    dataSource,
    {
      adminEmail: env.SEED_ADMIN_EMAIL,
      adminPassword: env.SEED_ADMIN_PASSWORD,
      secondDesigner: isProduction
        ? undefined
        : {
            email: env.SEED_DESIGNER2_EMAIL,
            password: env.SEED_DESIGNER2_PASSWORD,
          },
      demoAccounts: skipDemoAccounts
        ? null
        : {
            STAFF: {
              email: env.SEED_STAFF_EMAIL,
              password: env.SEED_STAFF_PASSWORD,
            },
            DESIGNER: {
              email: env.SEED_DESIGNER_EMAIL,
              password: env.SEED_DESIGNER_PASSWORD,
            },
            SUPPLIER: {
              email: env.SEED_SUPPLIER_EMAIL,
              password: env.SEED_SUPPLIER_PASSWORD,
            },
            CUSTOMER: {
              email: env.SEED_CUSTOMER_EMAIL,
              password: env.SEED_CUSTOMER_PASSWORD,
            },
          },
    },
    new BcryptPasswordHasher(),
  );
  console.log('[seed] 5 roles: OK');
  console.log(
    `[seed] Danh mục: +${result.catalog.stylesCreated} phong cách, +${result.catalog.categoriesCreated} danh mục sản phẩm`,
  );
  console.log(
    `[seed] Trợ lý AI: +${result.catalog.promptTemplatesCreated} prompt, ${result.catalog.promptTemplatesUpdated} prompt có version mới (từ ai-knowledge/prompts), ${result.catalog.styleGuidesUpdated} phong cách được thay mô tả chi tiết`,
  );
  console.log(
    result.adminCreated
      ? `[seed] Đã tạo Admin ${env.SEED_ADMIN_EMAIL}`
      : `[seed] Admin ${env.SEED_ADMIN_EMAIL} đã tồn tại, bỏ qua`,
  );
  if (skipDemoAccounts) {
    console.log(
      '[seed] NODE_ENV=production: bỏ qua tài khoản demo (đặt SEED_DEMO_ACCOUNTS=true để tạo)',
    );
  }
  for (const demo of result.demoUsers) {
    console.log(
      demo.created
        ? `[seed] Đã tạo ${demo.role} ${demo.email}`
        : `[seed] ${demo.role} ${demo.email} đã tồn tại, bỏ qua`,
    );
  }
  if (withDevData) {
    const dev = await seedDevData(dataSource, {
      customer: env.SEED_CUSTOMER_EMAIL,
      staff: env.SEED_STAFF_EMAIL,
      designer: env.SEED_DESIGNER_EMAIL,
      supplier: env.SEED_SUPPLIER_EMAIL,
      secondDesigner: env.SEED_DESIGNER2_EMAIL,
    });
    console.log(
      `[seed:dev] +${dev.apartmentsCreated} căn, +${dev.floorsCreated} tầng, +${dev.projectsCreated} dự án, +${dev.productsCreated} sản phẩm`,
    );
    if (dev.blockCodesSkipped.length) {
      console.log(
        `[seed:dev] block_code đã thuộc sản phẩm khác, bỏ qua: ${dev.blockCodesSkipped.join(', ')}`,
      );
    }
    for (const p of dev.projects) {
      console.log(
        `[seed:dev] Dự án ${p.code}: projectId=${p.id} apartmentId=${p.apartmentId}`,
      );
    }

    // Model 3D: upload qua ProductsService.uploadModel3d (cùng FileStorage, khóa, cột với PUT /products/:id/model-3d).
    const app = await NestFactory.createApplicationContext(AppModule, {
      logger: ['error', 'warn'],
    });
    try {
      const products = app.get(ProductsService, { strict: false });
      const models = await seedDevModels(
        dataSource,
        env.SEED_SUPPLIER_EMAIL,
        fileURLToPath(
          new URL('../../../test/fixtures/models/', import.meta.url),
        ),
        async ({ productId, supplierId, data, fileName }) => {
          await products.uploadModel3d(
            productId,
            {
              id: supplierId,
              email: env.SEED_SUPPLIER_EMAIL,
              role: 'SUPPLIER',
            },
            {
              buffer: data,
              size: data.length,
              originalname: fileName,
              mimetype: 'model/gltf-binary',
            },
          );
        },
      );
      console.log(
        `[seed:dev] Model 3D: +${models.uploaded.length} sản phẩm (đã có model thì bỏ qua)`,
      );
      for (const s of models.skipped) {
        console.log(`[seed:dev] Không gắn model cho ${s.sku}: ${s.reason}`);
      }

      // Bản vẽ DEV-DEMO-V4: upload và duyệt qua đúng service để món có room_id, scene có roomId / boundary.
      const dxfPath = fileURLToPath(
        new URL('../../../test/fixtures/demo-v4.dxf', import.meta.url),
      );
      const teamProject = dev.projects.find(
        (p) => p.code === DEV_TEAM_PROJECT_CODE,
      );
      if (!existsSync(dxfPath) || !teamProject) {
        console.log(
          '[seed:dev] Không có test/fixtures/demo-v4.dxf: bỏ qua bản vẽ',
        );
      } else {
        const idOf = async (email: string) => {
          const [row] = (await dataSource.query(
            'SELECT id FROM users WHERE email = $1',
            [email.trim().toLowerCase()],
          )) as { id: string }[];
          return row.id;
        };
        const lead = {
          id: await idOf(env.SEED_DESIGNER_EMAIL),
          email: env.SEED_DESIGNER_EMAIL,
          role: 'DESIGNER' as const,
        };
        const customer = {
          id: await idOf(env.SEED_CUSTOMER_EMAIL),
          email: env.SEED_CUSTOMER_EMAIL,
          role: 'CUSTOMER' as const,
        };
        const data = readFileSync(dxfPath);
        const uploads = app.get(DesignUploadsService, { strict: false });
        const approvals = app.get(DesignProductsService, { strict: false });
        const drawing = await seedDevDrawing(
          dataSource,
          teamProject.id,
          env.SEED_DESIGNER2_EMAIL,
          {
            upload: async (revisionType) =>
              (
                await uploads.uploadLayout(
                  teamProject.id,
                  lead,
                  {
                    title: 'Mặt bằng demo-v4 (dev)',
                    description: null,
                    revisionType,
                    addressedCommentIds: [],
                  },
                  {
                    files: [],
                    file: {
                      buffer: data,
                      size: data.length,
                      originalname: 'demo-v4.dxf',
                      mimetype: 'application/dxf',
                    },
                  },
                )
              ).version.id,
            approve: async (versionId) => {
              await approvals.approve(versionId, customer);
            },
          },
        );
        console.log(
          `[seed:dev] Bản vẽ ${DEV_TEAM_PROJECT_CODE}: ${drawing.uploaded ? 'đã upload' : 'đã có, bỏ qua'}; giao phòng: ${drawing.roomAssigned ? 'mới' : 'không đổi'}`,
        );
        if (drawing.approvalBlocked) {
          console.log(
            `[seed:dev] Khách chưa duyệt được: ${drawing.approvalBlocked}`,
          );
        }
      }
    } finally {
      await app.close();
    }
  }
} finally {
  await dataSource.destroy();
}
