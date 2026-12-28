import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/platform/database/migrate.js';
import { createTestDatabase } from '../support/database.js';

const USER = '00000000-0000-7000-8000-000000000001';
const DENIED = { code: '42501' };

describe('identity tables and the privileges of the app account', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: Client;

  beforeAll(async () => {
    database = await createTestDatabase();
    app = new Client({ connectionString: database.url('meetdibs_app') });
    await app.connect();
    await app.query(
      `INSERT INTO users (id, email, full_name) VALUES ($1, 'an@example.test', 'An')`,
      [USER],
    );
  });

  afterAll(async () => {
    await app.end();
    await database.drop();
  });

  it('has nothing left to apply when migrations run again', async () => {
    expect(await migrate(database.url('meetdibs_owner'))).toEqual([]);
  });

  it('starts with the three roles', async () => {
    const { rows } = await app.query('SELECT code FROM roles ORDER BY code');
    expect(rows).toEqual([{ code: 'ADMIN' }, { code: 'ORGANIZER' }, { code: 'PARTICIPANT' }]);
  });

  it.each([
    'CREATE TABLE sneaky (id int)',
    'ALTER TABLE users ADD COLUMN sneaky int',
    'DROP TABLE users',
    'ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_no_overlap',
    'DELETE FROM users WHERE id IS NULL',
    'DELETE FROM meetings WHERE id IS NULL',
    `INSERT INTO roles (code, name) VALUES ('ROOT', 'Root')`,
  ])('cannot run: %s', async (statement) => {
    await expect(app.query(statement)).rejects.toMatchObject(DENIED);
  });

  it('AC-US20-05 can add to the audit log but never change or remove an entry', async () => {
    await app.query(
      `INSERT INTO audit_logs (actor_id, action, target_type, target_id) VALUES ($1, 'ROLES_CHANGED', 'USER', $1)`,
      [USER],
    );
    const { rowCount } = await app.query('SELECT id FROM audit_logs');
    expect(rowCount).toBe(1);
    for (const statement of [
      `UPDATE audit_logs SET action = 'X' WHERE id IS NOT NULL`,
      'DELETE FROM audit_logs WHERE id IS NOT NULL',
      'TRUNCATE audit_logs',
    ]) {
      await expect(app.query(statement)).rejects.toMatchObject(DENIED);
    }
  });

  it('stores only Argon2id password hashes', async () => {
    const insert = (hash: string) =>
      app.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [
        USER,
        hash,
      ]);
    await expect(insert('plain text password')).rejects.toMatchObject({
      constraint: 'user_credentials_password_hash_check',
    });
    await insert('$argon2id$v=19$m=19456,t=2,p=1$c2FsdA$aGFzaA');
  });

  it('stores only 32-byte session token hashes, each once', async () => {
    const hash = randomBytes(32);
    const insert = (value: Buffer, lifetime = '7 days') =>
      app.query(
        'INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + $3::interval)',
        [USER, value, lifetime],
      );
    await expect(insert(randomBytes(16))).rejects.toMatchObject({
      constraint: 'sessions_token_hash_check',
    });
    await expect(insert(hash, '0 days')).rejects.toMatchObject({
      constraint: 'sessions_expires_check',
    });
    await insert(hash);
    await expect(insert(hash)).rejects.toMatchObject({ constraint: 'sessions_token_hash_key' });
    await app.query('DELETE FROM sessions WHERE user_id = $1', [USER]);
  });
});
