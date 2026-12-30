import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PooledCompanyDatabases } from '../../src/platform/database/company-databases.js';
import { createTestDatabase } from '../support/database.js';

describe('TC-N1-24 connections shared by several companies', () => {
  const [a, b] = [randomUUID(), randomUUID()];
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let companies: PooledCompanyDatabases;
  beforeAll(async () => {
    database = await createTestDatabase();
    companies = new PooledCompanyDatabases(database.url('meetdibs_app'), 3);
  });
  afterAll(async () => {
    await companies.destroy();
    await database.drop();
  });

  const current = sql<{ id: string; pid: number }>`
    SELECT current_setting('app.company_id') AS id, pg_backend_pid() AS pid FROM pg_sleep(0.002)`;

  it('answers 200 mixed requests on 3 connections, each for its own company', async () => {
    const wanted = Array.from({ length: 200 }, (_, i) => (i % 2 ? a : b));
    const answers = await Promise.all(
      wanted.map(async (id, i) => {
        const db = companies.open(id);
        const run = () => current.execute(db);
        // Every fifth one is a transaction that fails halfway.
        if (i % 5 === 0) {
          await db
            .transaction()
            .execute((trx) => sql`SELECT 1 / 0`.execute(trx))
            .catch(() => undefined);
        }
        const { rows } =
          i % 3 ? await run() : await db.transaction().execute((t) => current.execute(t));
        return rows[0]!;
      }),
    );
    expect(answers.map(({ id }) => id)).toEqual(wanted);
    expect(new Set(answers.map(({ pid }) => pid)).size).toBe(3);
  });
});
