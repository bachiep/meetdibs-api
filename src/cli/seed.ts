import { openDatabase } from '../platform/database/database.js';
import { seed } from '../seed/seed.js';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const db = openDatabase(url);
try {
  const result = await seed(db, new Date(), process.env.NODE_ENV);
  console.log(
    result === 'CREATED' ? 'Đã tạo dữ liệu mẫu.' : 'Đã có dữ liệu mẫu, không thay đổi gì.',
  );
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
