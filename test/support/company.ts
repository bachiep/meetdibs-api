import { Client } from 'pg';
import { EQUIPMENT_TYPES, HOUSE_RULES } from '../../src/catalog/create-company.js';

/** The company that tests work in unless they say otherwise. */
export const COMPANY = '00000000-0000-7000-8000-00000000000a';
export const COMPANY_OWNER = '00000000-0000-7000-8000-00000000000b';

/** A company needs an owner; this one has no role, so tests can count administrators themselves. */
export async function addTestCompany(url: string) {
  const db = await connectTo(url, COMPANY);
  try {
    await db.query(`
      BEGIN;
      INSERT INTO companies (id, name, status, owner_id, approved_at)
      VALUES ('${COMPANY}', 'Sao Mai', 'ACTIVE', '${COMPANY_OWNER}', now());
      WITH account AS (INSERT INTO accounts (email) VALUES ('owner@example.test') RETURNING id, email)
      INSERT INTO users (id, account_id, email, full_name, status)
      SELECT '${COMPANY_OWNER}', id, email, 'Zoe Owner', 'ACTIVE' FROM account;
      COMMIT;`);
    await db.query(
      'INSERT INTO equipment_types (name, code) SELECT name, code FROM json_to_recordset($1) AS t (name text, code text)',
      [JSON.stringify(EQUIPMENT_TYPES)],
    );
    await db.query('INSERT INTO house_rules (content) VALUES ($1)', [HOUSE_RULES]);
  } finally {
    await db.end();
  }
}

/** A plain connection that writes into one company, as the app's own connections do. */
export async function connectTo(url: string, companyId = COMPANY) {
  const db = new Client({ connectionString: url, options: `-c app.company_id=${companyId}` });
  await db.connect();
  return db;
}
