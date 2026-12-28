import { migrate } from '../../src/platform/database/migrate.js';
import { asAdmin, TEMPLATE, urlFor } from './database.js';

export async function setup() {
  try {
    await asAdmin(
      `DROP DATABASE IF EXISTS ${TEMPLATE} WITH (FORCE)`,
      `CREATE DATABASE ${TEMPLATE} OWNER meetdibs_owner`,
    );
  } catch (error) {
    throw new Error('Test database is not reachable. Run "npm run db:test:up" first.', {
      cause: error,
    });
  }
  await migrate(urlFor('meetdibs_owner', TEMPLATE));
}
