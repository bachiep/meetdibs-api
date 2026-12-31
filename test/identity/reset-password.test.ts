import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCompany } from '../../src/catalog/create-company.js';
import { resetPassword } from '../../src/cli/reset-account-password.js';
import { openDatabase, type Database } from '../../src/platform/database/database.js';
import { api, startApp, WEB } from '../support/app.js';
import { connectOwner, PASSWORD } from '../support/people.js';

const NEW_PASSWORD = 'another long enough password';

describe('A4 a password reset by a command on the server', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let platform: Database;

  beforeAll(async () => {
    running = await startApp();
    owner = await connectOwner(running.database.url('meetdibs_owner'));
    platform = openDatabase(running.database.url('meetdibs_platform'));
  });
  afterAll(async () => {
    await Promise.all([owner.db.end(), platform.destroy()]);
    await running.stop();
  });

  const login = (email: string, password: string) =>
    api(running.server).post('/api/v1/auth/login').set('Origin', WEB).send({ email, password });
  const signIn = async (email: string) =>
    (await login(email, PASSWORD).expect(200)).get('Set-Cookie')![0]!.split(';')[0]!;
  const me = (cookie: string) => api(running.server).get('/api/v1/auth/me').set('Cookie', cookie);
  const entries = async (accountId: string) =>
    (
      await owner.db.query<Record<string, unknown>>(
        `SELECT l.actor_id, l.details, l.company_id = u.company_id AS same_company
         FROM audit_logs l JOIN users u ON u.id = l.target_id 
         WHERE u.account_id = $1 AND l.action = 'PASSWORD_RESET'`,
        [accountId],
      )
    ).rows;

  it('opens an account that 100 failures closed, and signs out only that person', async () => {
    const [user, colleague] = [await owner.addUser(), await owner.addUser()];
    const [mine, theirs] = [await signIn(user.email), await signIn(colleague.email)];
    await owner.db.query(
      'UPDATE user_credentials SET failed_attempts = 100 WHERE account_id = $1',
      [user.accountId],
    );
    await login(user.email, PASSWORD).expect(401);

    await resetPassword(platform, {
      email: ` ${user.email.toUpperCase()} `,
      password: NEW_PASSWORD,
    });

    await me(mine).expect(401);
    await me(theirs).expect(200);
    await login(user.email, PASSWORD).expect(401);
    await login(user.email, NEW_PASSWORD).expect(200);
    await login(colleague.email, PASSWORD).expect(200);
  });

  it('leaves one entry in each company of that person, without the email', async () => {
    const user = await owner.addUser();
    await platform.transaction().execute((trx) =>
      createCompany(trx, {
        name: 'Second',
        owner: { accountId: user.accountId, email: user.email, fullName: 'An' },
      }),
    );
    await resetPassword(platform, { email: user.email, password: NEW_PASSWORD });
    const entry = { actor_id: null, details: {}, same_company: true };
    expect(await entries(user.accountId)).toEqual([entry, entry]);
  });

  it.each([
    ['a short password', { password: 'x'.repeat(14) }, 'password'],
    ['an email without an account', { email: 'nobody@example.test' }, 'Không có tài khoản'],
  ])('refuses %s and changes nothing', async (_, change, reason) => {
    const user = await owner.addUser();
    const cookie = await signIn(user.email);
    const input = { email: user.email, password: NEW_PASSWORD, ...change };
    await expect(resetPassword(platform, input)).rejects.toThrow(reason);
    await me(cookie).expect(200);
    await login(user.email, PASSWORD).expect(200);
    expect(await entries(user.accountId)).toEqual([]);
  });
});
