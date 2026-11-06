// Chạy: `npm run seed` (trên bản build trong dist/). Chạy lại nhiều lần không tạo trùng.
// `npm run seed:dev` (cờ `--dev`): thêm dữ liệu dev (căn, tầng, dự án IN_DESIGN, sản phẩm + model 3D); chặn khi NODE_ENV=production.
import { fileURLToPath } from 'node:url';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../../app.module.js';
import { ProductsService } from '../../modules/products/products.service.js';
import { validateEnv } from '../../config/env.validation.js';
import { BcryptPasswordHasher } from '../../infrastructure/bcrypt-password-hasher.js';
import {
  buildTypeOrmOptions,
  ENTITIES_GLOB,
} from '../postgres/typeorm-options.js';
import { seedDatabase, seedDevData, seedDevModels } from './seed.js';

try {
  process.loadEnvFile();
} catch {
  // Không có file .env: dùng biến môi trường sẵn có của process.
}

const env = validateEnv(process.env);
const isProduction = env.NODE_ENV === 'production';
const withDevData = process.argv.includes('--dev');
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
      demoAccounts: isProduction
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
    result.adminCreated
      ? `[seed] Đã tạo Admin ${env.SEED_ADMIN_EMAIL}`
      : `[seed] Admin ${env.SEED_ADMIN_EMAIL} đã tồn tại, bỏ qua`,
  );
  if (isProduction) {
    console.log('[seed] NODE_ENV=production: bỏ qua tài khoản demo');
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
    } finally {
      await app.close();
    }
  }
} finally {
  await dataSource.destroy();
}
