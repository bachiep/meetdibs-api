import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFirstAdmin } from '../../src/identity/create-admin.js';
import { verifyPassword } from '../../src/identity/password.js';
import { openDatabase, type Database } from '../../src/platform/database/database.js';
import { createTestDatabase } from '../support/database.js';

const input = {
  email: ' Boss@Example.test ',
  fullName: 'Boss',
  password: 'a long enough password',
};

describe('AC-KT01-06 the first administrator', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Database;
  beforeAll(async () => {
    database = await createTestDatabase();
    db = openDatabase(database.url('meetdibs_app'));
  });
  afterAll(async () => {
    await db.destroy();
    await database.drop();
  });

  it('refuses a password shorter than 15 characters', async () => {
    await expect(createFirstAdmin(db, { ...input, password: 'x'.repeat(14) })).rejects.toThrow();
  });

  it('is created once, even when two commands run together, and never changed', async () => {
    const results = await Promise.all([createFirstAdmin(db, input), createFirstAdmin(db, input)]);
    expect(results.sort()).toEqual(['CREATED', 'EXISTS']);
    const again = { ...input, email: 'other@example.test', password: 'a different password' };
    expect(await createFirstAdmin(db, again)).toBe('EXISTS');

    const admins = await db
      .selectFrom('users as u')
      .innerJoin('user_roles as ur', 'ur.user_id', 'u.id')
      .innerJoin('roles as r', 'r.id', 'ur.role_id')
      .innerJoin('user_credentials as c', 'c.user_id', 'u.id')
      .select(['u.email', 'u.status', 'r.code', 'c.password_hash'])
      .execute();
    expect(admins).toMatchObject([{ email: 'boss@example.test', status: 'ACTIVE', code: 'ADMIN' }]);
    expect(await verifyPassword(input.password, admins[0]!.password_hash)).toBe(true);

    const log = await db
      .selectFrom('audit_logs')
      .select(['actor_id', 'action', 'details'])
      .execute();
    expect(log).toEqual([
      { actor_id: null, action: 'ROLES_CHANGED', details: { from: [], to: ['ADMIN'] } },
    ]);
  });
});
