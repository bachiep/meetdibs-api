import { PooledCompanyDatabases } from '../platform/database/company-databases.js';
import { openDatabase } from '../platform/database/database.js';
import { seed } from '../seed/seed.js';

const { DATABASE_URL: url, PLATFORM_DATABASE_URL: platformUrl, NODE_ENV } = process.env;
if (!url || !platformUrl) throw new Error('DATABASE_URL or PLATFORM_DATABASE_URL is not set');

const companies = new PooledCompanyDatabases(url);
const platform = openDatabase(platformUrl);
try {
  const result = await seed({ platform, companies }, new Date(), NODE_ENV);
  console.log(
    result === 'CREATED' ? 'Đã tạo dữ liệu mẫu.' : 'Đã có dữ liệu mẫu, không thay đổi gì.',
  );
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await Promise.all([companies.destroy(), platform.destroy()]);
}
