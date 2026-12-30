import { Client } from 'pg';
import request from 'supertest';
import { describe, expect, it, onTestFinished } from 'vitest';
import { startApp } from '../support/app.js';

async function start(options?: Parameters<typeof startApp>[0]) {
  const running = await startApp(options);
  let stopped = false;
  const stop = async () => {
    if (!stopped) await running.stop();
    stopped = true;
  };
  onTestFinished(stop);
  return { ...running, stop };
}

async function asPostgres<T>(url: string, run: (client: Client) => Promise<T>) {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

const APP_CONNECTIONS = `FROM pg_stat_activity WHERE datname = current_database() AND usename IN ('meetdibs_app', 'meetdibs_platform')`;

describe('health', () => {
  it('is alive and ready with a database', async () => {
    const { server } = await start();
    const live = await request(server).get('/health/live');
    expect([live.status, live.body]).toEqual([200, { status: 'ok' }]);
    expect((await request(server).get('/health/ready')).status).toBe(200);
  });

  it.each(['DATABASE_URL', 'PLATFORM_DATABASE_URL'])(
    'stays alive but not ready when %s does not answer',
    async (name) => {
      const { server } = await start({
        env: { [name]: 'postgresql://meetdibs_app:test@127.0.0.1:1/none' },
      });
      expect((await request(server).get('/health/live')).status).toBe(200);
      const ready = await request(server).get('/health/ready');
      expect([ready.status, ready.body]).toEqual([503, { status: 'unavailable' }]);
    },
  );

  it('recovers after the database drops every connection', async () => {
    const { server, database } = await start();
    await request(server).get('/health/ready').expect(200);
    await asPostgres(database.url('postgres'), (client) =>
      client.query(`SELECT pg_terminate_backend(pid) ${APP_CONNECTIONS}`),
    );
    await expect
      .poll(async () => (await request(server).get('/health/ready')).status, { timeout: 5_000 })
      .toBe(200);
  });

  it('closes its database connections when it stops', async () => {
    const { app, server, database } = await start();
    await request(server).get('/health/ready').expect(200);
    const count = () =>
      asPostgres(database.url('postgres'), async (client) => {
        const { rows } = await client.query<{ open: number }>(
          `SELECT count(*)::int AS open ${APP_CONNECTIONS}`,
        );
        return rows[0]!.open;
      });
    expect(await count()).toBeGreaterThan(0);
    await app.close();
    await expect.poll(count, { timeout: 2_000 }).toBe(0);
  });
});
