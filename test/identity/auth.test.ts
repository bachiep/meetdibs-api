import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteExpiredSessions } from '../../src/identity/sessions.js';
import { hashPassword } from '../../src/identity/password.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp, WEB } from '../support/app.js';
import { COMPANY } from '../support/company.js';
import { connectOwner, PASSWORD } from '../support/people.js';

const DAY = 24 * 60 * 60_000;
const START = new Date('2027-01-04T02:00:00Z');

describe('KT-01 signing in and out', () => {
  let now = START;
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;

  beforeAll(async () => {
    running = await startApp({ env: { BEHIND_PROXY: 'true' }, clock: { now: () => now } });
    owner = await connectOwner(running.database.url('meetdibs_owner'));
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });

  const post = (path: string, { cookie = '', ip = '10.0.0.1', origin = WEB } = {}) =>
    api(running.server)
      .post(`/api/v1/auth/${path}`)
      .set({ Origin: origin, Cookie: cookie, 'X-Forwarded-For': ip });
  const login = (email: string, password = PASSWORD, options?: Parameters<typeof post>[1]) =>
    post('login', options).send({ email, password });
  const me = (cookie: string) => api(running.server).get('/api/v1/auth/me').set('Cookie', cookie);
  const cookieOf = (response: request.Response) =>
    response.get('Set-Cookie')?.[0]?.split(';')[0] ?? '';
  const signIn = async (email: string) => cookieOf(await login(email).expect(200));
  const withoutId = (response: request.Response) => ({
    ...(response.body as object),
    requestId: undefined,
  });
  const failures = async (accountId: string) => {
    const { rows } = await owner.db.query<{ failed_attempts: number }>(
      'SELECT failed_attempts FROM user_credentials WHERE account_id = $1',
      [accountId],
    );
    return rows[0]!.failed_attempts;
  };
  const sessionCount = async (accountId: string) =>
    (await owner.db.query('SELECT id FROM sessions WHERE account_id = $1', [accountId])).rowCount;

  it('AC-KT01-01 lets an active user in with the right password', async () => {
    const user = await owner.addUser({ roles: ['PARTICIPANT', 'ORGANIZER'], fullName: 'An' });
    const response = await login(user.email);
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      items: [{ id: COMPANY, name: 'Sao Mai', unavailable: null }],
    });
    const profile = {
      id: user.id,
      email: user.email,
      fullName: 'An',
      roles: ['ORGANIZER', 'PARTICIPANT'],
    };
    expect((await me(cookieOf(response))).body).toEqual(profile);
  });

  it('accepts an email typed with capitals and spaces', async () => {
    const user = await owner.addUser();
    await login(`  ${user.email.toUpperCase()} `).expect(200);
  });

  it('sets a cookie that scripts cannot read and other sites cannot send', async () => {
    const user = await owner.addUser();
    const cookie = (await login(user.email)).get('Set-Cookie')![0]!;
    expect(cookie).toMatch(
      /^session=[\w-]{43}; Max-Age=604800; Path=\/; Expires=[^;]+; HttpOnly; SameSite=Lax$/,
    );
  });

  it('AC-KT01-02 gives the same answer to a wrong email and a wrong password', async () => {
    const user = await owner.addUser();
    const wrongPassword = await login(user.email, 'not the password');
    const wrongEmail = await login('nobody@example.test');
    expect([wrongPassword.status, wrongEmail.status]).toEqual([401, 401]);
    expect(withoutId(wrongPassword)).toEqual(withoutId(wrongEmail));
    expect(wrongPassword.get('Set-Cookie')).toBeUndefined();
  });

  it.each(['PENDING', 'LOCKED', 'INACTIVE'] as const)(
    'AC-KT01-03 lets a %s person sign in, but not into that company',
    async (status) => {
      const user = await owner.addUser({ status });
      const response = await login(user.email).expect(200);
      const reason = `PERSON_${status}`;
      expect(response.body).toEqual({
        items: [{ id: COMPANY, name: 'Sao Mai', unavailable: reason }],
      });
      const refused = await me(cookieOf(response)).expect(403);
      expect(refused.body).toMatchObject({ code: 'COMPANY_UNAVAILABLE', details: { reason } });
    },
  );

  it('AC-KT01-03 keeps out an account that has no password yet', async () => {
    const user = await owner.addUser({ password: false });
    await login(user.email).expect(401);
  });

  it('AC-KT01-04 refuses a session after signing out', async () => {
    const cookie = await signIn((await owner.addUser()).email);
    const response = await post('logout', { cookie }).expect(204);
    expect(response.get('Set-Cookie')![0]).toMatch(/^session=; .*Expires=Thu, 01 Jan 1970/);
    await me(cookie).expect(401);
    await post('logout', { cookie }).expect(204);
  });

  it('AC-KT01-04 keeps a person out as soon as they are locked, without ending the session', async () => {
    const user = await owner.addUser();
    const cookie = await signIn(user.email);
    await me(cookie).expect(200);
    await owner.db.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [user.id]);
    const refused = await me(cookie).expect(403);
    expect(refused.body).toMatchObject({ details: { reason: 'PERSON_LOCKED' } });
    expect(await sessionCount(user.accountId)).toBe(1);
  });

  it('signs out every device of one person and nobody else', async () => {
    const user = await owner.addUser();
    const [phone, laptop] = [await signIn(user.email), await signIn(user.email)];
    const other = await signIn((await owner.addUser()).email);
    await post('logout-all', { cookie: phone }).expect(204);
    await me(phone).expect(401);
    await me(laptop).expect(401);
    await me(other).expect(200);
    await post('logout-all').expect(401);
  });

  it('AC-KT01-05 makes repeated failures wait, only for that account from that address', async () => {
    const [user, colleague] = [await owner.addUser(), await owner.addUser()];
    for (let i = 0; i < 5; i++) await login(user.email, 'wrong').expect(401);
    const blocked = await login(user.email);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({
      code: 'RATE_LIMITED',
      details: { retryAfterSeconds: 900 },
    });
    await login(user.email, PASSWORD, { ip: '10.0.0.2' }).expect(200);
    await login(colleague.email).expect(200);
    now = new Date(now.getTime() + 15 * 60_000);
    await login(user.email).expect(200);
  });

  it('AC-KT01-05 cannot be avoided by sending the guesses together', async () => {
    const user = await owner.addUser();
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => login(user.email, 'wrong')),
    );
    const statuses = responses.map((response) => response.status);
    expect(statuses.filter((status) => status === 401)).toHaveLength(5);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
    expect(await failures(user.accountId)).toBe(5);
  });

  it('AC-KT01-05 stops an address that fails with one email after another', async () => {
    const user = await owner.addUser();
    const from = (ip: string, email: string, password: string) => login(email, password, { ip });
    // An office behind one address: signing in with the right password is never counted.
    for (let i = 0; i < 6; i++) await from('10.2.0.1', user.email, PASSWORD).expect(200);
    // Together, because checking a password is slow on purpose.
    const failed = await Promise.all(
      Array.from({ length: 100 }, (_, i) => from('10.2.0.1', `${i}@example.test`, 'wrong')),
    );
    expect(new Set(failed.map(({ status }) => status))).toEqual(new Set([401]));
    const blocked = await from('10.2.0.1', user.email, PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.body).toMatchObject({ code: 'RATE_LIMITED' });
    await from('10.2.0.2', user.email, PASSWORD).expect(200);
    now = new Date(now.getTime() + 15 * 60_000);
    await from('10.2.0.1', user.email, PASSWORD).expect(200);
  });

  it('AC-KT01-05 counts the whole IPv6 network of one visitor as one address', async () => {
    const user = await owner.addUser();
    const from = (ip: string, password = 'wrong') => login(user.email, password, { ip });
    // The same network, written in different ways.
    for (const ip of [
      '2001:db8:0:7::1',
      '2001:DB8::7:a:b:c:d',
      '2001:db8:0:7:ffff::',
      '2001:0db8:0000:0007::2',
    ])
      await from(ip).expect(401);
    await from('2001:db8:0:7:1:2:3:4').expect(401);
    await from('2001:db8:0:7::99', PASSWORD).expect(429);
    await from('2001:db8:0:8::1', PASSWORD).expect(200);
    await from('::1', PASSWORD).expect(200);
  });

  it('believes only the address added by the proxy', async () => {
    const user = await owner.addUser();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      statuses.push((await login(user.email, 'wrong', { ip: `1.1.1.${i}, 10.0.0.9` })).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('AC-KT01-07 disables the password after 100 failures in a row, from anywhere', async () => {
    const user = await owner.addUser();
    const setFailures = (count: number) =>
      owner.db.query('UPDATE user_credentials SET failed_attempts = $2 WHERE account_id = $1', [
        user.accountId,
        count,
      ]);
    await setFailures(99);
    await login(user.email, PASSWORD, { ip: '10.1.0.1' }).expect(200);
    expect(await failures(user.accountId)).toBe(0);
    await setFailures(99);
    await login(user.email, 'wrong', { ip: '10.1.0.2' }).expect(401);
    await login(user.email, PASSWORD, { ip: '10.1.0.3' }).expect(401);
  });

  it('ends a session exactly seven days after signing in', async () => {
    const signedIn = now;
    const cookie = await signIn((await owner.addUser()).email);
    now = new Date(signedIn.getTime() + 7 * DAY - 1_000);
    await me(cookie).expect(200);
    now = new Date(signedIn.getTime() + 7 * DAY);
    await me(cookie).expect(401);
  });

  it('stores only a hash of the session token', async () => {
    const user = await owner.addUser();
    const token = (await signIn(user.email)).slice('session='.length);
    const { rows } = await owner.db.query<{ token_hash: Buffer; row: string }>(
      'SELECT token_hash, s::text AS row FROM sessions s WHERE account_id = $1',
      [user.accountId],
    );
    expect(rows[0]!.token_hash).toEqual(createHash('sha256').update(token).digest());
    expect(rows[0]!.row).not.toContain(token);
  });

  it.each([
    ['another site', 'https://evil.example'],
    ['no stated origin', ''],
  ])('refuses a change requested by %s', async (_, origin) => {
    const user = await owner.addUser();
    await login(user.email, PASSWORD, { origin }).expect(403);
    const cookie = await signIn(user.email);
    await post('logout', { cookie, origin }).expect(403);
    await me(cookie).expect(200);
  });

  it.each([
    ['a huge password', { email: 'a@example.test', password: 'x'.repeat(300) }],
    ['a null character', { email: 'a\0@example.test', password: 'x' }],
    ['a missing password', { email: 'a@example.test' }],
    ['a value of the wrong type', { email: { $ne: '' }, password: 'x' }],
    ['an unknown field', { email: 'a@example.test', password: 'x', roles: ['ADMIN'] }],
  ])('rejects %s as invalid input', async (_, body) => {
    const response = await post('login').send(body);
    expect([response.status, (response.body as { code: string }).code]).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
  });

  it.each(['', 'session=', 'session=nonsense', `session=${'A'.repeat(43)}`])(
    'treats the cookie "%s" as not signed in',
    async (cookie) => {
      const response = await me(cookie);
      expect([response.status, (response.body as { code: string }).code]).toEqual([
        401,
        'UNAUTHENTICATED',
      ]);
    },
  );

  it('opens no session when the password is changed during a sign-in', async () => {
    const user = await owner.addUser();
    // Only a superuser can see what another account's connection is waiting for.
    const { db: observer } = await connectOwner(running.database.url('postgres'));
    const { db: locker } = await connectOwner(running.database.url('meetdibs_owner'));
    try {
      await locker.query('BEGIN');
      await locker.query('UPDATE user_credentials SET password_hash = $2 WHERE account_id = $1', [
        user.accountId,
        await hashPassword('another long password'),
      ]);
      const pending = login(user.email).then((response) => response.status);
      await expect
        .poll(async () => {
          const { rowCount } = await observer.query(
            `SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`,
          );
          return rowCount;
        })
        .toBe(1);
      await locker.query('COMMIT');
      expect(await pending).toBe(401);
      expect(await sessionCount(user.accountId)).toBe(0);
    } finally {
      await Promise.all([locker.end(), observer.end()]);
    }
  });

  it('cleans up expired sessions and keeps the others', async () => {
    const user = await owner.addUser();
    await signIn(user.email);
    now = new Date(now.getTime() + 8 * DAY);
    const cookie = await signIn(user.email);
    const db = running.app.get(PlatformDatabase);
    expect(await deleteExpiredSessions(db, now)).toBeGreaterThan(0);
    expect(await sessionCount(user.accountId)).toBe(1);
    await me(cookie).expect(200);
  });

  it('writes no password, email or token to the log', async () => {
    const user = await owner.addUser();
    const cookie = await signIn(user.email);
    await login(user.email, 'a wrong secret');
    const log = running.logger.lines.join('\n');
    for (const secret of [PASSWORD, 'a wrong secret', user.email, cookie.slice(8)]) {
      expect(log).not.toContain(secret);
    }
  });
});

describe('KT-01 with other settings', () => {
  it('sends a Secure, host-bound cookie over https', async () => {
    const running = await startApp({ env: { APP_URL: 'https://rooms.example.test' } });
    const owner = await connectOwner(running.database.url('meetdibs_owner'));
    const user = await owner.addUser();
    await owner.db.end();
    const response = await api(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', 'https://rooms.example.test')
      .send({ email: user.email, password: PASSWORD });
    await running.stop();
    expect(response.get('Set-Cookie')![0]).toMatch(
      /^__Host-session=.*; Path=\/; .*HttpOnly; Secure; SameSite=Lax$/,
    );
  });

  it('ignores a forwarded address when no proxy is in front', async () => {
    const running = await startApp();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) {
      const response = await api(running.server)
        .post('/api/v1/auth/login')
        .set({ Origin: WEB, 'X-Forwarded-For': `1.1.1.${i}` })
        .send({ email: 'nobody@example.test', password: 'wrong' });
      statuses.push(response.status);
    }
    await running.stop();
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
  });
});
