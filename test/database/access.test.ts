import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../../src/platform/database/migrate.js';
import { COMPANY, connectTo } from '../support/company.js';
import { createTestDatabase } from '../support/database.js';

const USER = '00000000-0000-7000-8000-000000000001';
const DENIED = { code: '42501' };

describe('identity tables and the privileges of the two runtime accounts', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let app: Client;
  let platform: Client;

  beforeAll(async () => {
    database = await createTestDatabase();
    app = await connectTo(database.url('meetdibs_app'));
    platform = await connectTo(database.url('meetdibs_platform'));
    await platform.query(`INSERT INTO accounts (id, email) VALUES ($1, 'an@example.test')`, [USER]);
    await app.query(
      `INSERT INTO users (id, account_id, email, full_name) VALUES ($1, $1, 'an@example.test', 'An')`,
      [USER],
    );
  });

  afterAll(async () => {
    await Promise.all([app.end(), platform.end()]);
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
    `INSERT INTO cancel_reasons (code, name) VALUES ('MINE', 'Mine')`,
    `UPDATE cancel_reasons SET name = 'Mine' WHERE code = 'OTHER'`,
    `DELETE FROM cancel_reasons WHERE code = 'OTHER'`,
    'SELECT id FROM accounts',
    'SELECT account_id FROM user_credentials',
    'SELECT account_id FROM account_emails',
    'SELECT account_id FROM account_tokens',
    'SELECT account_id FROM privacy_consents',
    'SELECT id FROM sessions',
    'UPDATE companies SET max_users = 1000 WHERE id IS NOT NULL',
    `UPDATE companies SET status = 'ACTIVE' WHERE id IS NOT NULL`,
    `UPDATE companies SET owner_id = '${USER}' WHERE id IS NOT NULL`,
    `INSERT INTO companies (name, owner_id) VALUES ('Mine', '${USER}')`,
  ])('the app cannot run: %s', async (statement) => {
    await expect(app.query(statement)).rejects.toMatchObject(DENIED);
  });

  it.each([
    'departments',
    'rooms',
    'equipment',
    'meetings',
    'meeting_participants',
    'room_bookings',
    'equipment_bookings',
    'notifications',
    'audit_logs',
  ])('ADR-0010 the platform account cannot read %s', async (table) => {
    await expect(platform.query(`SELECT FROM ${table}`)).rejects.toMatchObject(DENIED);
  });

  it('lets the app rename its own company only', async () => {
    const { rowCount } = await app.query(
      `UPDATE companies SET name = 'Sao Mai' WHERE id IS NOT NULL`,
    );
    expect(rowCount).toBe(1);
    const elsewhere = await connectTo(database.url('meetdibs_app'), USER);
    try {
      expect((await elsewhere.query('SELECT id FROM companies')).rowCount).toBe(0);
      expect((await elsewhere.query('SELECT id FROM users')).rowCount).toBe(0);
      await expect(
        elsewhere.query(`INSERT INTO rooms (company_id, name, capacity) VALUES ($1, 'X', 4)`, [
          COMPANY,
        ]),
      ).rejects.toMatchObject(DENIED);
    } finally {
      await elsewhere.end();
    }
  });

  it('answers nothing at all on a connection without a company', async () => {
    const lost = new Client({ connectionString: database.url('meetdibs_app') });
    await lost.connect();
    try {
      await expect(lost.query('SELECT id FROM rooms')).rejects.toMatchObject({ code: '42704' });
      await expect(
        lost.query(`INSERT INTO rooms (name, capacity) VALUES ('X', 4)`),
      ).rejects.toMatchObject({ code: '42704' });
    } finally {
      await lost.end();
    }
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
      platform.query('INSERT INTO user_credentials (account_id, password_hash) VALUES ($1, $2)', [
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
      platform.query(
        'INSERT INTO sessions (account_id, token_hash, expires_at) VALUES ($1, $2, now() + $3::interval)',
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
    await platform.query('DELETE FROM sessions WHERE account_id = $1', [USER]);
  });
});
