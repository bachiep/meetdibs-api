import { migrate } from '../../src/platform/database/migrate.js';
import { addTestCompany } from './company.js';
import { asAdmin, EMPTY, ONE_COMPANY, urlFor } from './database.js';

export async function setup() {
  try {
    await asAdmin(
      `DROP DATABASE IF EXISTS ${EMPTY} WITH (FORCE)`,
      `CREATE DATABASE ${EMPTY} OWNER meetdibs_owner`,
    );
  } catch (error) {
    throw new Error('Test database is not reachable. Run "npm run db:test:up" first.', {
      cause: error,
    });
  }
  await migrate(urlFor('meetdibs_owner', EMPTY));
  await asAdmin(
    `DROP DATABASE IF EXISTS ${ONE_COMPANY} WITH (FORCE)`,
    `CREATE DATABASE ${ONE_COMPANY} TEMPLATE ${EMPTY} OWNER meetdibs_owner`,
  );
  await addTestCompany(urlFor('meetdibs_owner', ONE_COMPANY));
}
