import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MailJob } from '../../src/notification/mail-job.js';
import { api, startApp, WEB } from '../support/app.js';
import { COMPANY } from '../support/company.js';
import { MAIL_ENV, TestMailbox } from '../support/mail.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = new Date('2026-12-28T07:03:00Z');
const VERSION = '2027-01-01';
type Person = { id: string; email: string; accountId: string; cookie: string };

describe('US-18 inviting people into a company', () => {
  const mailbox = new TestMailbox();
  let now = START;
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let an: Person;
  let people = 0;

  const post = (path: string, body?: object, cookie = an.cookie) =>
    api(running.server).post(`/api/v1/${path}`).set({ Origin: WEB, Cookie: cookie }).send(body);
  const cookieOf = (headers: string[] | undefined) => headers?.[0]?.split(';')[0] ?? '';
  const signIn = async (email: string, password = PASSWORD) => {
    const response = await post('auth/login', { email, password }, '').expect(200);
    return cookieOf(response.get('Set-Cookie'));
  };
  const addPerson = async (fullName: string, roles: Role[]): Promise<Person> => {
    const person = await owner.addUser({ fullName, roles });
    return { ...person, cookie: await signIn(person.email) };
  };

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
    await owner.db.query(`DELETE FROM invitations;
      UPDATE companies SET max_users = 1000, status = 'ACTIVE'`);
    an = await addPerson('An', ['ADMIN']);
    await deliver();
  });

  const fresh = () => `moi-${(people += 1)}@example.test`;
  const invite = async (emails: string[], more: object = {}, cookie = an.cookie) =>
    post('invitations', { emails, roles: ['ORGANIZER'], ...more }, cookie);
  const resultsOf = async (emails: string[], cookie?: string) => {
    const response = await invite(emails, {}, cookie);
    expect(response.status).toBe(200);
    return (response.body as { items: { email: string; result: string }[] }).items;
  };
  const deliver = async () => {
    await running.app.get(MailJob).run();
    return mailbox.take();
  };
  const tokenFor = async (email: string) => {
    const mails = await deliver();
    return /\/invitation#([\w-]{43})/.exec(mails.find(({ to }) => to === email)!.text)![1]!;
  };
  const invited = async (email = fresh()) => {
    expect(await resultsOf([email])).toEqual([{ email, result: 'INVITED' }]);
    return { email, token: await tokenFor(email) };
  };
  const list = async () =>
    (await api(running.server).get('/api/v1/invitations').set('Cookie', an.cookie).expect(200))
      .body as { items: { id: string; email: string; state: string }[]; quota: object };
  const idOf = async (email: string) =>
    (await list()).items.find((item) => item.email === email)!.id;
  const join = (token: string, more: object = {}) =>
    post(
      'auth/accept-invitation',
      { token, fullName: 'Mới', password: PASSWORD, privacyVersion: VERSION, ...more },
      '',
    );
  const staff = async () =>
    (await owner.db.query(`SELECT id FROM users WHERE status <> 'INACTIVE'`)).rowCount!;
  const roomFor = async (places: number) =>
    owner.db.query('UPDATE companies SET max_users = $1', [(await staff()) + places]);

  async function suspendDuringAcceptance(accept: () => PromiseLike<{ status: number }>) {
    const before = await staff();
    await owner.db.query('BEGIN');
    let finished = false;
    let committed = false;
    const waiting = async () =>
      (
        await owner.db.query<{ blocked: boolean }>(`SELECT EXISTS (
      SELECT 1 FROM pg_stat_activity WHERE datname=current_database()
      AND pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS blocked`)
      ).rows[0]!.blocked;
    try {
      await owner.db.query(
        "UPDATE companies SET status='SUSPENDED', suspended_at=now() WHERE id=(SELECT company_id FROM invitations ORDER BY id LIMIT 1)",
      );
      const result = Promise.resolve(accept()).then((r) => {
        finished = true;
        return r.status;
      });
      await expect.poll(async () => finished || (await waiting())).toBe(true);
      await owner.db.query('COMMIT');
      committed = true;
      expect(await result).toBe(409);
      expect(await staff()).toBe(before);
      expect((await owner.db.query('SELECT id FROM invitations')).rowCount).toBe(1);
    } catch (error) {
      if (!committed) await owner.db.query('ROLLBACK');
      throw error;
    }
  }

  it('rejects a new account if suspension wins the company lock', async () => {
    const { token } = await invited();
    await suspendDuringAcceptance(() => join(token));
  });

  it('TC-N2-15 AC-US18-01 somebody new is staff only after accepting, in the invited role', async () => {
    const before = await staff();
    const { email, token } = await invited();
    expect(await staff()).toBe(before);

    now = new Date(START.getTime() + 72 * HOUR - MINUTE);
    const view = await post('auth/invitation', { token }, '').expect(200);
    expect(view.body).toEqual({
      company: 'Sao Mai',
      email,
      hasAccount: false,
      mustConsent: true,
    });
    const response = await join(token).expect(200);
    expect(await staff()).toBe(before + 1);
    const me = await api(running.server)
      .get('/api/v1/auth/me')
      .set('Cookie', cookieOf(response.get('Set-Cookie')));
    expect(me.body).toMatchObject({ email, fullName: 'Mới', roles: ['ORGANIZER'] });
    await signIn(email);
  });

  it('TC-N2-16 AC-US18-01 refuses after 72 hours, and a second use', async () => {
    const late = await invited();
    const used = await invited();
    await join(used.token).expect(200);
    const before = await staff();
    now = new Date(START.getTime() + 72 * HOUR);
    for (const { token } of [late, used]) {
      expect((await post('auth/invitation', { token }, '')).body).toMatchObject({
        code: 'INVALID_STATE',
      });
      await join(token).expect(409);
    }
    expect(await staff()).toBe(before);
    expect((await list()).items).toMatchObject([{ email: late.email, state: 'EXPIRED' }]);
  });

  it('TC-N2-17 TC-N2-21 AC-US18-02 AC-US18-06 says for each line what became of it', async () => {
    const dung = await addPerson('Dũng', ['ORGANIZER']);
    const [x1, x2] = [fresh(), fresh()];
    const lines = [x1, 'sai', dung.email.toUpperCase(), x2, ` ${x1.toUpperCase()} `];
    expect(await resultsOf(lines)).toEqual([
      { email: x1, result: 'INVITED' },
      { email: 'sai', result: 'INVALID_EMAIL' },
      { email: dung.email, result: 'ALREADY_MEMBER' },
      { email: x2, result: 'INVITED' },
      { email: x1, result: 'ALREADY_INVITED' },
    ]);
    expect((await deliver()).map(({ to }) => to).sort()).toEqual([x1, x2].sort());
  });

  it('TC-N2-18 AC-US18-03 only administrators invite, list, resend and withdraw', async () => {
    const { email } = await invited();
    const id = await idOf(email);
    const binh = await addPerson('Bình', ['ORGANIZER']);
    await deliver();
    expect((await invite([fresh()], {}, binh.cookie)).status).toBe(403);
    expect((await post(`invitations/${id}/resend`, {}, binh.cookie)).status).toBe(403);
    const remove = api(running.server).delete(`/api/v1/invitations/${id}`);
    await remove.set({ Origin: WEB, Cookie: binh.cookie }).expect(403);
    await api(running.server).get('/api/v1/invitations').set('Cookie', binh.cookie).expect(403);
    expect((await list()).items).toHaveLength(1);
    expect(await deliver()).toEqual([]);
  });

  it('TC-N2-19 AC-US18-04 sending it again ends the first link', async () => {
    const { email, token } = await invited();
    await post(`invitations/${await idOf(email)}/resend`).expect(204);
    await join(token).expect(409);
    const second = await tokenFor(email);
    await join(token).expect(409);
    await join(second).expect(200);
  });

  it('AC-US18-04 sends an invitation three times an hour at most', async () => {
    const { email } = await invited();
    const id = await idOf(email);
    await post(`invitations/${id}/resend`).expect(204);
    await post(`invitations/${id}/resend`).expect(204);
    await post(`invitations/${id}/resend`).expect(429);
    now = new Date(START.getTime() + HOUR);
    await post(`invitations/${id}/resend`).expect(204);
  });

  it('E1 E2 preserves the last slot across withdrawal and concurrent resends', async () => {
    const { email } = await invited();
    const id = await idOf(email);
    const again = () => post(`invitations/${id}/resend`);
    await again().expect(204);
    const responses = await Promise.all([again(), again()]);
    expect(responses.map((r) => r.status).sort()).toEqual([204, 429]);
    await api(running.server)
      .delete(`/api/v1/invitations/${id}`)
      .set({ Origin: WEB, Cookie: an.cookie })
      .expect(204);
    now = new Date(START.getTime() + HOUR - 1);
    expect(await resultsOf([email.toUpperCase()])).toEqual([{ email, result: 'RATE_LIMITED' }]);
    now = new Date(START.getTime() + HOUR);
    await invited(email);
  });

  it('TC-N2-20 AC-US18-05 withdrawing breaks the link and gives the place back', async () => {
    await roomFor(1);
    const { email, token } = await invited();
    const other = fresh();
    expect(await resultsOf([other])).toEqual([{ email: other, result: 'QUOTA_REACHED' }]);
    await api(running.server)
      .delete(`/api/v1/invitations/${await idOf(email)}`)
      .set({ Origin: WEB, Cookie: an.cookie })
      .expect(204);
    await join(token).expect(409);
    await invited(other);
  });

  it('TC-N2-22 AC-US18-07 the last place goes to one of two administrators', async () => {
    const second = await addPerson('Dũng', ['ADMIN']);
    for (let round = 0; round < 20; round++) {
      await owner.db.query('DELETE FROM invitations');
      await roomFor(1);
      const both = await Promise.all([
        resultsOf([fresh()], an.cookie),
        resultsOf([fresh()], second.cookie),
      ]);
      expect(both.map(([line]) => line!.result).sort()).toEqual(['INVITED', 'QUOTA_REACHED']);
    }
  });

  it('TC-N2-26 AC-US18-10 a lower limit sends nobody away, but lets nobody in', async () => {
    const { email, token } = await invited();
    const late = fresh();
    now = new Date(START.getTime() - 80 * HOUR);
    await resultsOf([late]);
    now = START;
    await owner.db.query('UPDATE companies SET max_users = 1');
    await signIn(an.email);
    const other = fresh();
    expect(await resultsOf([other])).toEqual([{ email: other, result: 'QUOTA_REACHED' }]);
    const again = await post(`invitations/${await idOf(late)}/resend`);
    expect(again.body).toMatchObject({ code: 'QUOTA_REACHED' });
    await join(token).expect(200); // its place was counted when it was sent
    await signIn(email);
  });

  it('TC-N2-27 AC-US18-11 a company that waits for approval cannot invite', async () => {
    await owner.db.query(`UPDATE companies SET status = 'PENDING'`);
    const response = await invite([fresh()]);
    expect(response.body).toMatchObject({ code: 'INVALID_STATE' });
    expect((response.body as { message: string }).message).toContain('chờ duyệt');
    expect(await deliver()).toEqual([]);
  });

  describe('somebody who already has an account', () => {
    let giang: Person;
    beforeEach(async () => {
      // Works elsewhere: here the account alone, with a password and a name in the other company.
      giang = await addPerson('Giang', ['PARTICIPANT']);
      const other = '00000000-0000-7000-8000-0000000000b0';
      await owner.db.query('BEGIN');
      await owner.db.query(
        `INSERT INTO companies (id, name, owner_id, status) VALUES ($1, 'Bến Xanh', $2, 'ACTIVE')
         ON CONFLICT DO NOTHING`,
        [other, giang.id],
      );
      await owner.db.query(`DELETE FROM user_roles WHERE user_id = $1`, [giang.id]);
      await owner.db.query(`UPDATE users SET company_id = $1 WHERE id = $2`, [other, giang.id]);
      await owner.db.query(`UPDATE companies SET owner_id = $2 WHERE id = $1`, [other, giang.id]);
      await owner.db.query('COMMIT');
    });
    const accept = (token: string, cookie = giang.cookie, more: object = {}) =>
      post('me/accept-invitation', { token, privacyVersion: VERSION, ...more }, cookie);

    it('TC-N2-23 AC-US18-08 looks the same to the administrator', async () => {
      const email = fresh();
      const [theirs, unknown] = [await invite([giang.email]), await invite([email])];
      const shape = (body: unknown, email: string) => JSON.stringify(body).replaceAll(email, '?');
      expect(theirs.status).toBe(unknown.status);
      expect(shape(theirs.body, giang.email)).toBe(shape(unknown.body, email));
    });

    it('rejects an existing account if suspension wins the company lock', async () => {
      const { token } = await invited(giang.email);
      await suspendDuringAcceptance(() => accept(token));
    });

    it('TC-N2-24 AC-KT02-01 signs in and accepts, without a new password', async () => {
      const { token } = await invited(giang.email);
      const view = await post('auth/invitation', { token }, '').expect(200);
      expect(view.body).toMatchObject({ hasAccount: true, email: null });
      await join(token).expect(409); // cannot be used to set a password
      const companies = await accept(token).expect(200);
      expect(
        (companies.body as { items: { name: string }[] }).items.map(({ name }) => name),
      ).toEqual(['Bến Xanh', 'Sao Mai']);
      const here = await api(running.server).get('/api/v1/auth/me').set('Cookie', giang.cookie);
      expect(here.body).toMatchObject({ fullName: 'Giang', roles: ['ORGANIZER'] });
      await signIn(giang.email);
    });

    it('TC-N2-25 AC-US18-09 refuses another account without saying whose it is', async () => {
      const ha = await addPerson('Hà', ['PARTICIPANT']);
      const { token } = await invited(giang.email);
      const response = await accept(token, ha.cookie);
      expect(response.status).toBe(403);
      expect(response.text).not.toContain(giang.email);
      await accept(token).expect(200);
    });

    it('TC-6-20 AC-KT02-07 asks an account to agree once for each version', async () => {
      const first = await invited(giang.email);
      const refused = await accept(first.token, giang.cookie, { privacyVersion: undefined });
      expect(refused.status).toBe(400);
      await accept(first.token).expect(200);
      const person = await owner.db.query<{ id: string }>(
        'SELECT id FROM users WHERE account_id = $1 AND company_id = $2',
        [giang.accountId, COMPANY],
      );
      await owner.db.query(
        `UPDATE users SET status = 'INACTIVE', deactivated_at = now() WHERE id = $1`,
        [person.rows[0]!.id],
      );
      const again = await invited(giang.email);
      const view = await post('auth/invitation', { token: again.token }, '');
      expect(view.body).toMatchObject({ mustConsent: false });
      await accept(again.token, giang.cookie, { privacyVersion: undefined }).expect(200);
      // Back in the same profile, so that the meetings of before are still theirs.
      const { rows } = await owner.db.query(
        `SELECT id, status FROM users WHERE account_id = $1 AND company_id = $2`,
        [giang.accountId, COMPANY],
      );
      expect(rows).toEqual([{ id: person.rows[0]!.id, status: 'ACTIVE' }]);
    });
  });

  it('TC-6-20 AC-KT02-07 creates nothing without agreement to the current notice', async () => {
    const { email, token } = await invited();
    for (const privacyVersion of [undefined, '2020-01-01']) {
      const response = await join(token, { privacyVersion });
      expect(response.body).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { fields: [{ path: 'privacyVersion' }] },
      });
    }
    const accounts = () => owner.db.query('SELECT id FROM accounts WHERE email = $1', [email]);
    expect((await accounts()).rowCount).toBe(0);
    await join(token).expect(200);
    const { rows } = await owner.db.query(
      `SELECT c.version, c.accepted_at FROM privacy_consents c
       JOIN accounts a ON a.id = c.account_id WHERE a.email = $1`,
      [email],
    );
    expect(rows).toEqual([{ version: VERSION, accepted_at: now }]);
  });

  it('AC-US18-01 two clicks at once let one person in once', async () => {
    for (let round = 0; round < 10; round++) {
      const { email, token } = await invited();
      const answers = await Promise.all([join(token), join(token)]);
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
      const { rowCount } = await owner.db.query('SELECT id FROM users WHERE email = $1', [email]);
      expect(rowCount).toBe(1);
    }
  });

  it('AC-US18-05 withdrawing wins over accepting at the same moment', async () => {
    const { email, token } = await invited();
    await owner.db.query('BEGIN');
    await owner.db.query('DELETE FROM invitations');
    const answer = join(token).then((response) => response);
    const waiting = () =>
      owner.db.query(`SELECT 1 FROM pg_locks WHERE NOT granted
        AND pid IN (SELECT pid FROM pg_stat_activity WHERE datname = current_database())`);
    await expect.poll(async () => (await waiting()).rowCount).toBeGreaterThan(0);
    await owner.db.query('COMMIT');
    expect((await answer).status).toBe(409);
    const { rowCount } = await owner.db.query('SELECT id FROM accounts WHERE email = $1', [email]);
    expect(rowCount).toBe(0);
  });

  it('writes down who invited and who withdrew, without the address', async () => {
    const { email, token } = await invited();
    const id = await idOf(email);
    await join(token).expect(200);
    const { rows } = await owner.db.query<{ action: string; row: string }>(
      `SELECT action, to_jsonb(l)::text AS row FROM audit_logs l WHERE actor_id = $1 ORDER BY id`,
      [an.id],
    );
    expect(rows.map(({ action }) => action)).toEqual(['PERSON_INVITED', 'ROLES_CHANGED']);
    expect(rows[0]!.row).toContain(id);
    expect(rows.map(({ row }) => row).join()).not.toContain(email);
    const log = running.logger.lines.join('\n');
    expect(log).not.toContain(email);
    expect(log).not.toContain(token);
  });
});
