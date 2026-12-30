import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createFirstCompany } from '../../src/cli/first-company.js';
import { verifyPassword } from '../../src/identity/password.js';
import { openDatabase, type Database } from '../../src/platform/database/database.js';
import { createTestDatabase, EMPTY } from '../support/database.js';
import { connectOwner } from '../support/people.js';

const input = {
  companyName: ' Sao Mai ',
  email: ' Boss@Example.test ',
  fullName: 'Boss',
  password: 'a long enough password',
};

describe('AC-KT01-06 the first company and its owner', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let platform: Database;
  let reader: Awaited<ReturnType<typeof connectOwner>>['db'];
  beforeAll(async () => {
    database = await createTestDatabase(EMPTY);
    platform = openDatabase(database.url('meetdibs_platform'));
    reader = (await connectOwner(database.url('meetdibs_owner'))).db;
  });
  afterAll(async () => {
    await Promise.all([platform.destroy(), reader.end()]);
    await database.drop();
  });

  it('refuses a password shorter than 15 characters', async () => {
    await expect(
      createFirstCompany(platform, { ...input, password: 'x'.repeat(14) }),
    ).rejects.toThrow();
  });

  it('TC-N1-27 is created once, even when two commands run together, and never changed', async () => {
    const results = await Promise.all([
      createFirstCompany(platform, input),
      createFirstCompany(platform, input),
    ]);
    expect(results.sort()).toEqual(['CREATED', 'EXISTS']);
    const again = { ...input, email: 'other@example.test', password: 'a different password' };
    expect(await createFirstCompany(platform, again)).toBe('EXISTS');

    const read = async (sql: string) => (await reader.query<Record<string, string>>(sql)).rows;
    const owners = await read(
      `SELECT c.name, c.status, u.email, u.status AS person, a.email AS login, r.code, p.password_hash
       FROM companies c JOIN users u ON u.id = c.owner_id AND u.company_id = c.id
       JOIN accounts a ON a.id = u.account_id JOIN user_credentials p ON p.account_id = a.id
       JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id`,
    );
    expect(owners).toMatchObject([
      {
        name: 'Sao Mai',
        status: 'ACTIVE',
        email: 'boss@example.test',
        person: 'ACTIVE',
        login: 'boss@example.test',
        code: 'ADMIN',
      },
    ]);
    expect(await verifyPassword(input.password, owners[0]!.password_hash!)).toBe(true);
    expect(await read('SELECT code FROM equipment_types ORDER BY code')).toEqual(
      ['BT', 'LO', 'MC', 'TV', 'WC'].map((code) => ({ code })),
    );
    expect(await read('SELECT content FROM house_rules')).toEqual([
      { content: expect.stringContaining('Đặt phòng vừa số người') as string },
    ]);
    expect(await read('SELECT actor_id, action, details FROM audit_logs')).toEqual([
      { actor_id: null, action: 'ROLES_CHANGED', details: { from: [], to: ['ADMIN'] } },
    ]);
  });
});
