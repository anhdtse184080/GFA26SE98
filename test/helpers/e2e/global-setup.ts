import { createE2eDataSource } from './database.js';

/**
 * Chạy một lần trước toàn bộ e2e: kết nối DB test (docker-compose.test.yml) và chạy migration.
 * DB chưa bật → dừng với hướng dẫn thay vì treo.
 */
export default async function globalSetup(): Promise<void> {
  const dataSource = createE2eDataSource();
  try {
    await dataSource.initialize();
  } catch (error) {
    throw new Error(
      'Không kết nối được PostgreSQL cho e2e. Bật DB test: `docker compose -f docker-compose.test.yml up -d` ' +
        `(${error instanceof Error ? error.message : String(error)})`,
    );
  }
  try {
    await dataSource.runMigrations({ transaction: 'each' });
  } finally {
    await dataSource.destroy();
  }
}
