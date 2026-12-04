/// <reference types="vite/client" />
import { DataSource } from 'typeorm';
import { validateEnv } from '../../../src/config/env.validation.js';
import { buildTypeOrmOptions } from '../../../src/database/postgres/typeorm-options.js';
import { seedDatabase } from '../../../src/database/seeds/seed.js';
import { FakePasswordHasher } from '../fakes.js';
import { applyE2eEnv } from './env.js';

// Nạp migration và entity từ mã nguồn TS (không cần `npm run build`).
const migrationModules = import.meta.glob<Record<string, unknown>>(
  '../../../src/database/postgres/migrations/*.ts',
  { eager: true },
);
const entityModules = import.meta.glob<Record<string, unknown>>(
  '../../../src/modules/**/entities/*.entity.ts',
  { eager: true },
);

function classesOf(modules: Record<string, Record<string, unknown>>) {
  return Object.values(modules).flatMap((mod) =>
    Object.values(mod).filter(
      (value): value is new () => unknown => typeof value === 'function',
    ),
  );
}

export function createE2eDataSource(): DataSource {
  applyE2eEnv();
  const env = validateEnv(process.env);
  return new DataSource({
    ...buildTypeOrmOptions(env),
    entities: classesOf(entityModules) as never,
    migrations: classesOf(migrationModules).filter((cls) =>
      typeof (cls.prototype as { up?: unknown }).up === 'function',
    ) as never,
  });
}

/** Tài khoản seed cho mỗi role (mật khẩu theo `E2E_ENV`). */
export function seedCredentials() {
  const env = validateEnv(process.env);
  return {
    ADMIN: { email: env.SEED_ADMIN_EMAIL, password: env.SEED_ADMIN_PASSWORD },
    STAFF: { email: env.SEED_STAFF_EMAIL, password: env.SEED_STAFF_PASSWORD },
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
  } as const;
}

/** Seed tối thiểu: 5 role, mỗi role 1 tài khoản ACTIVE, phong cách + danh mục chuẩn. */
export async function seedMinimal(dataSource: DataSource): Promise<void> {
  const creds = seedCredentials();
  await seedDatabase(
    dataSource,
    {
      adminEmail: creds.ADMIN.email,
      adminPassword: creds.ADMIN.password,
      demoAccounts: {
        STAFF: creds.STAFF,
        DESIGNER: creds.DESIGNER,
        SUPPLIER: creds.SUPPLIER,
        CUSTOMER: creds.CUSTOMER,
      },
    },
    new FakePasswordHasher(),
  );
}

/** Xóa sạch dữ liệu (giữ bảng `migrations`) rồi seed lại. Gọi ở `beforeAll` của mỗi file e2e. */
export async function resetDatabase(dataSource: DataSource): Promise<void> {
  const rows: { tablename: string }[] = await dataSource.query(
    `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'migrations'`,
  );
  if (rows.length > 0) {
    await dataSource.query(
      `TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} RESTART IDENTITY CASCADE`,
    );
  }
  await seedMinimal(dataSource);
}
