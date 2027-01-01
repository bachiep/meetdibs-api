import { afterAll, beforeAll, expect, it } from 'vitest';
import { openPool } from '../../src/platform/database/database.js';
import { asAdmin, createTestDatabase } from '../support/database.js';

let database: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  database = await createTestDatabase();
});
afterAll(() => database.drop());

it('keeps running when the database ends a connection in the middle of a transaction', async () => {
  const pool = openPool(database.url('meetdibs_app'));
  try {
    const client = await pool.connect();
    const { rows } = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
    await client.query('BEGIN');
    const ended = new Promise((resolve) => client.once('end', resolve));
    await asAdmin(`SELECT pg_terminate_backend(${rows[0]!.pid})`);
    await ended;
    await expect(client.query('COMMIT')).rejects.toThrow();
    client.release(true);

    expect((await pool.query('SELECT 1 AS one')).rows).toEqual([{ one: 1 }]);
  } finally {
    await pool.end();
  }
});
