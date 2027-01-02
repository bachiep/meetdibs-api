import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MailJob } from '../../src/notification/mail-job.js';
import { api, startApp, WEB } from '../support/app.js';
import { MAIL_ENV, TestMailbox } from '../support/mail.js';
import { connectOwner, PASSWORD } from '../support/people.js';

const MINUTE = 60_000;
const START = new Date('2026-12-28T07:03:00Z');
const NEW_PASSWORD = 'bon con meo di hop sang nay';

describe('KT-02 a forgotten or changed password', () => {
  const mailbox = new TestMailbox();
  let now = START;
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let binh: { accountId: string; email: string };

  beforeAll(async () => {
    running = await startApp({ env: MAIL_ENV, clock: { now: () => now }, mailer: mailbox });
    owner = await connectOwner(running.database.url('meetdibs_owner'));
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    now = START;
    binh = await owner.addUser({ roles: ['ORGANIZER'], fullName: 'Bình' });
  });

  const after = (minutes: number) => void (now = new Date(START.getTime() + minutes * MINUTE));
  const post = (path: string, body: object, cookie = '') =>
    api(running.server).post(`/api/v1/${path}`).set({ Origin: WEB, Cookie: cookie }).send(body);
  const signIn = async (password = PASSWORD) => {
    const response = await post('auth/login', { email: binh.email, password });
    return {
      status: response.status,
      cookie: response.get('Set-Cookie')?.[0]?.split(';')[0] ?? '',
    };
  };
  const isSignedIn = async (cookie: string) =>
    (await api(running.server).get('/api/v1/me/companies').set('Cookie', cookie)).status === 200;
  const queued = async () =>
    (await owner.db.query('SELECT id FROM account_emails WHERE account_id = $1', [binh.accountId]))
      .rowCount!;
  /** The answer does not wait for the email to be written down, so this does. */
  const forget = async (expected: number, email = binh.email) => {
    const response = await post('auth/forgot-password', { email });
    await expect.poll(queued).toBe(expected);
    return response;
  };
  const deliver = async () => {
    await running.app.get(MailJob).run();
    return mailbox.take().filter(({ to }) => to === binh.email); // not what earlier tests left
  };
  const tokenIn = (text: string) => /\/reset-password#([\w-]{43})/.exec(text)![1]!;
  const askForToken = async (expected = 1) => {
    await forget(expected);
    return tokenIn((await deliver())[0]!.text);
  };
  const reset = (token: string, password = NEW_PASSWORD) =>
    post('auth/reset-password', { token, password });

  it('TC-6-11 AC-KT02-03 answers the same whether or not there is an account', async () => {
    const unknown = await post('auth/forgot-password', { email: 'khong@example.test' });
    const known = await forget(1, `  ${binh.email.toUpperCase()} `);
    expect([unknown.status, unknown.text]).toEqual([204, '']);
    expect([known.status, known.text]).toEqual([204, '']);
    const mails = await deliver();
    expect(mails).toMatchObject([{ to: binh.email, subject: 'Đặt lại mật khẩu MeetDibs' }]);
  });

  it('TC-6-12 AC-KT02-09 sends three emails an hour and says nothing about it', async () => {
    for (const count of [1, 2, 3]) await forget(count);
    const fourth = await post('auth/forgot-password', { email: binh.email });
    expect([fourth.status, fourth.text]).toEqual([204, '']);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(await queued()).toBe(3);
    after(61);
    await forget(4);
  });

  it('TC-6-13 AC-KT02-04 a reset ends every session and the old password', async () => {
    const [one, two] = [await signIn(), await signIn()];
    await reset(await askForToken()).expect(204);
    expect([await isSignedIn(one.cookie), await isSignedIn(two.cookie)]).toEqual([false, false]);
    expect((await signIn()).status).toBe(401);
    expect((await signIn(NEW_PASSWORD)).status).toBe(200);
    expect(await deliver()).toMatchObject([{ to: binh.email, subject: 'Mật khẩu đã được đổi' }]);
  });

  it('TC-6-14 AC-KT02-02 refuses a link that is late, used or replaced, in the same words', async () => {
    const first = await askForToken();
    after(30);
    const late = await reset(first);
    const replacement = await askForToken(2);
    const replaced = await reset(first);
    after(30 + 29);
    await reset(replacement).expect(204);
    const used = await reset(replacement, 'another long password 9');
    for (const response of [late, replaced, used]) {
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        code: 'INVALID_STATE',
        message: (late.body as { message: string }).message,
      });
    }
    expect((await signIn(NEW_PASSWORD)).status).toBe(200);
  });

  it('P1 keeps three links valid until one is used', async () => {
    const tokens = [await askForToken(), await askForToken(2), await askForToken(3)];
    await reset(tokens[0]!).expect(204);
    for (const token of tokens) await reset(token).expect(409);
  });

  it('P2 serializes two different links for one account', async () => {
    const tokens = [await askForToken(), await askForToken(2)];
    const responses = await Promise.all(tokens.map((token) => reset(token)));
    expect(responses.map((r) => r.status).sort()).toEqual([204, 409]);
  });

  it('P2 invalidates outstanding links on an authenticated change', async () => {
    const { cookie } = await signIn();
    const tokens = [await askForToken(), await askForToken(2)];
    await post(
      'me/change-password',
      { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      cookie,
    ).expect(204);
    for (const token of tokens) await reset(token).expect(409);
  });

  it('TC-6-16 AC-KT02-02 two uses of one link at once: one works', async () => {
    for (let round = 0; round < 20; round++) {
      await owner.db.query('DELETE FROM account_emails');
      const token = await askForToken();
      const passwords = [`first password ${round} ok`, `second password ${round} ok`];
      const answers = await Promise.all(passwords.map((password) => reset(token, password)));
      expect(answers.map(({ status }) => status).sort()).toEqual([204, 409]);
    }
  }, 30_000);

  it('TC-6-17 AC-KT02-06 wants a long password that is not a common one', async () => {
    const token = await askForToken();
    const reasonFor = async (password: string) => {
      const response = await reset(token, password);
      return response.status === 204
        ? 'taken'
        : (response.body as { details: { fields: object[] } }).details.fields[0];
    };
    expect(await reasonFor('bon con meo di')).toEqual({ path: 'password', reason: 'too_small' });
    expect(await reasonFor('passwordpassword')).toEqual({ path: 'password', reason: 'common' });
    expect(await reasonFor(binh.email)).toEqual({ path: 'password', reason: 'common' });
    expect(await reasonFor('cathaibanghebon')).toBe('taken');
  });

  it('TC-6-18 AC-KT02-08 changes it with the old one, and keeps only this session', async () => {
    const [here, elsewhere] = [await signIn(), await signIn()];
    const change = (currentPassword: string) =>
      post('me/change-password', { currentPassword, newPassword: NEW_PASSWORD }, here.cookie);
    const wrong = await change('not my password at all');
    expect(wrong.status).toBe(400);
    expect(wrong.body).toMatchObject({
      details: { fields: [{ path: 'currentPassword', reason: 'wrong' }] },
    });
    expect(await isSignedIn(elsewhere.cookie)).toBe(true);
    expect(await queued()).toBe(0);

    await change(PASSWORD).expect(204);
    expect(await isSignedIn(here.cookie)).toBe(true);
    expect(await isSignedIn(elsewhere.cookie)).toBe(false);
    expect((await signIn(NEW_PASSWORD)).status).toBe(200);
    expect(await deliver()).toMatchObject([{ subject: 'Mật khẩu đã được đổi' }]);
  });

  it('AC-KT02-08 stops somebody who guesses the old password from an open session', async () => {
    const { cookie } = await signIn();
    const guess = (currentPassword: string) =>
      post('me/change-password', { currentPassword, newPassword: NEW_PASSWORD }, cookie);
    for (let count = 0; count < 5; count++) expect((await guess('wrong guess')).status).toBe(400);
    expect((await guess(PASSWORD)).status).toBe(429);
  });

  it('TC-6-19 AC-KT01-07 says once that the password was closed, and a reset opens it', async () => {
    await owner.db.query('UPDATE user_credentials SET failed_attempts = 99 WHERE account_id = $1', [
      binh.accountId,
    ]);
    for (let count = 0; count < 2; count++) {
      expect((await signIn('wrong password here')).status).toBe(401);
    }
    expect((await signIn()).status).toBe(401);
    expect(await deliver()).toMatchObject([{ subject: 'Mật khẩu của bạn đã bị ngừng dùng' }]);
    await reset(await askForToken(2)).expect(204);
    after(16); // the wait after the guesses above
    expect((await signIn(NEW_PASSWORD)).status).toBe(200);
  });

  it('AC-KT02-02 keeps the link out of the database and the log, and the address out of the log', async () => {
    const token = await askForToken();
    const { rows } = await owner.db.query<{ row: string }>(
      'SELECT to_jsonb(t)::text AS row FROM account_tokens t UNION ALL SELECT to_jsonb(e)::text FROM account_emails e',
    );
    expect(rows.map(({ row }) => row).join('\n')).not.toContain(token);
    await reset(token);
    const log = running.logger.lines.join('\n');
    expect(log).not.toContain(token);
    expect(log).not.toContain(binh.email);
  });

  it('writes down in each company that the password changed, and who did it', async () => {
    await reset(await askForToken()).expect(204);
    const { rows } = await owner.db.query(
      `SELECT l.action, l.actor_id = u.id AS own, l.details FROM audit_logs l
       JOIN users u ON u.id = l.target_id WHERE u.account_id = $1`,
      [binh.accountId],
    );
    expect(rows).toEqual([{ action: 'PASSWORD_RESET', own: true, details: {} }]);
  });
});
