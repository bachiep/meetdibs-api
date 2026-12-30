import { randomBytes } from 'node:crypto';
import { Client } from 'pg';

const HOST = process.env.TEST_DATABASE_HOST ?? '127.0.0.1:5434';
export const TEMPLATE = 'meetdibs_template';

export type Role = 'postgres' | 'meetdibs_owner' | 'meetdibs_app';
export const urlFor = (role: Role, database: string) =>
  `postgresql://${role}:test@${HOST}/${database}`;

export async function asAdmin(...statements: string[]) {
  const client = new Client({ connectionString: urlFor('postgres', 'postgres') });
  await client.connect();
  try {
    for (const statement of statements) await client.query(statement);
  } finally {
    await client.end();
  }
}

/** A private copy of the migrated database, so test files can commit without seeing each other. */
export async function createTestDatabase(template: typeof TEMPLATE | 'template0' = TEMPLATE) {
  const name = `test_${randomBytes(6).toString('hex')}`;
  await asAdmin(
    `CREATE DATABASE ${name} TEMPLATE ${template} OWNER meetdibs_owner`,
    `GRANT CONNECT ON DATABASE ${name} TO meetdibs_app`,
  );
  return {
    name,
    url: (role: Role) => urlFor(role, name),
    drop: () => asAdmin(`DROP DATABASE ${name} WITH (FORCE)`),
  };
}
