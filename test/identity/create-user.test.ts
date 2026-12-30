import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addPerson } from '../../src/cli/add-person.js';
import { createFirstCompany } from '../../src/cli/first-company.js';
import { verifyPassword } from '../../src/identity/password.js';
import { openDatabase, type Database } from '../../src/platform/database/database.js';
import { createTestDatabase, EMPTY } from '../support/database.js';
import { connectOwner } from '../support/people.js';

const password = 'a long enough password';
const input = {
  email: ' Mentor@Example.test ',
  fullName: ' Mentor ',
  roles: ['ORGANIZER', 'ADMIN'] as const,
  password,
};

describe('P1.6 people added by a command on the server', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let platform: Database;
  let reader: Awaited<ReturnType<typeof connectOwner>>['db'];
  let company: string;
  const read = async (sql: string) => (await reader.query<Record<string, unknown>>(sql)).rows;
  const everything = () =>
    read(`SELECT (SELECT count(*) FROM accounts) AS accounts, (SELECT count(*) FROM users) AS users,
      (SELECT count(*) FROM audit_logs) AS entries`);

  beforeAll(async () => {
    database = await createTestDatabase(EMPTY);
    platform = openDatabase(database.url('meetdibs_platform'));
    reader = (await connectOwner(database.url('meetdibs_owner'))).db;
    const boss = { companyName: 'Sao Mai', email: 'boss@example.test', fullName: 'Boss', password };
    await createFirstCompany(platform, boss);
    company = (await read('SELECT id FROM companies'))[0]!.id as string;
  });
  afterAll(async () => {
    await Promise.all([platform.destroy(), reader.end()]);
    await database.drop();
  });

  it('can sign in, has the roles asked for, and leaves one entry without a name or email', async () => {
    await addPerson(platform, company, input);
    const people = await read(
      `SELECT u.email, u.full_name, u.status, u.company_id, a.email AS login, p.password_hash,
         array(SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
               WHERE ur.user_id = u.id ORDER BY r.code) AS roles
       FROM users u JOIN accounts a ON a.id = u.account_id
       JOIN user_credentials p ON p.account_id = a.id WHERE u.email = 'mentor@example.test'`,
    );
    expect(people).toMatchObject([
      {
        full_name: 'Mentor',
        status: 'ACTIVE',
        company_id: company,
        login: 'mentor@example.test',
        roles: ['ADMIN', 'ORGANIZER'],
      },
    ]);
    expect(await verifyPassword(password, people[0]!.password_hash as string)).toBe(true);
    const entries = await read(
      `SELECT l.actor_id, l.action, l.details FROM audit_logs l JOIN users u ON u.id = l.target_id
       WHERE u.email = 'mentor@example.test'`,
    );
    expect(entries).toEqual([
      {
        actor_id: null,
        action: 'ROLES_CHANGED',
        details: { from: [], to: ['ADMIN', 'ORGANIZER'] },
      },
    ]);
  });

  it.each([
    ['an email in use, in other capitals', { email: 'BOSS@example.test' }, 'Email này đã có'],
    ['a short password', { password: 'x'.repeat(14) }, 'password'],
    ['no role', { roles: [] }, 'roles'],
    ['something that is not an email', { email: 'mentor' }, 'email'],
  ])('refuses %s and changes nothing', async (_, change, reason) => {
    const before = await everything();
    const person = { ...input, email: 'new@example.test', ...change };
    await expect(addPerson(platform, company, person)).rejects.toThrow(reason);
    expect(await everything()).toEqual(before);
  });

  it('refuses a company that does not exist', async () => {
    const before = await everything();
    const person = { ...input, email: 'new@example.test' };
    await expect(addPerson(platform, randomUUID(), person)).rejects.toThrow();
    expect(await everything()).toEqual(before);
  });
});
