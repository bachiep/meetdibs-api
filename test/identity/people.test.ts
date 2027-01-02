import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertSession } from '../../src/identity/sessions.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp, WEB } from '../support/app.js';
import { COMPANY_OWNER } from '../support/company.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, type Role } from '../support/people.js';
import { addSharedRooms } from '../support/rooms.js';

const NOW = new Date('2026-12-28T07:03:00Z');

describe('US-19 managing the people of a company', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let an: Person;
  let dung: Person;
  type Person = { id: string; email: string; accountId: string; cookie: string };

  const cookieFor = async (accountId: string) =>
    `session=${await insertSession(running.app.get(PlatformDatabase), accountId, NOW)}`;
  const addPerson = async (fullName: string, roles: Role[]): Promise<Person> => {
    const person = await owner.addUser({ fullName, roles, password: false });
    return { ...person, cookie: await cookieFor(person.accountId) };
  };
  const call = (method: 'get' | 'put' | 'patch', path: string, body?: object, cookie = an.cookie) =>
    api(running.server)[method](`/api/v1/${path}`).set({ Origin: WEB, Cookie: cookie }).send(body);
  const setStatus = (id: string, status: string, cookie = an.cookie) =>
    call('put', `users/${id}/status`, { status }, cookie);
  interface Page {
    items: { id: string; fullName: string; status: string }[];
    total: number;
  }
  const list = async (query: Record<string, string> = {}) =>
    (await call('get', `users?${new URLSearchParams(query).toString()}`).expect(200)).body as Page;
  const names = async (query: Record<string, string>) =>
    (await list(query)).items.map(({ fullName }) => fullName);
  const row = async (id: string) =>
    (
      await owner.db.query<object>(
        'SELECT full_name, email, status, department_id FROM users WHERE id = $1',
        [id],
      )
    ).rows[0];

  beforeAll(async () => {
    running = await startApp({ clock: { now: () => NOW } });
    owner = await connectOwner(running.database.url('meetdibs_owner'));
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    await owner.db.query(`
      TRUNCATE sessions, user_credentials, user_roles, audit_logs, meetings, rooms CASCADE;
      DELETE FROM users WHERE id <> '${COMPANY_OWNER}';
      DELETE FROM accounts a WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.account_id = a.id);
      DELETE FROM departments;`);
    an = await addPerson('An', ['ADMIN']);
    dung = await addPerson('Dũng', ['ORGANIZER']);
  });

  const addDepartment = async (name: string, status = 'ACTIVE') =>
    (
      await owner.db.query<{ id: string }>(
        'INSERT INTO departments (name, status) VALUES ($1, $2) RETURNING id',
        [name, status],
      )
    ).rows[0]!.id;

  it('TC-N2-45 AC-KT23-06 keeps the owner an administrator when another admin edits roles', async () => {
    const path = `users/${COMPANY_OWNER}/roles`;
    await call('put', path, { roles: ['ADMIN', 'ORGANIZER'] }).expect(200);
    const result = await call('put', path, { roles: ['PARTICIPANT'] });
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ code: 'FORBIDDEN' });
    const { rows } = await owner.db.query(
      `SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
       WHERE ur.user_id = $1 ORDER BY r.code`,
      [COMPANY_OWNER],
    );
    expect(rows).toEqual([{ code: 'ADMIN' }, { code: 'ORGANIZER' }]);
    await call('put', path, { roles: ['ADMIN'] }).expect(200);
  });

  it('TC-6-21 AC-US19-01 finds people by name or email, with or without accents', async () => {
    await owner.db.query(`UPDATE users SET email = 'dung@saomai.test' WHERE id = $1`, [dung.id]);
    await addPerson('Đặng Hà', ['PARTICIPANT']);
    for (const q of ['dũng', 'DŨNG', 'dung', 'DUNG@', 'dũng'.normalize('NFD')]) {
      expect(await names({ q })).toEqual(['Dũng']);
    }
    expect(await names({ q: 'dang h' })).toEqual(['Đặng Hà']);
    for (const q of ['%', '_', '\\']) expect(await list({ q })).toEqual({ items: [], total: 0 });
  });

  it('TC-6-21 AC-US19-01 filters by status and keeps the order from page to page', async () => {
    const locked = await owner.addUser({ fullName: 'Giang', status: 'LOCKED', password: false });
    expect(await list({ status: 'LOCKED' })).toMatchObject({
      items: [{ id: locked.id, status: 'LOCKED' }],
      total: 1,
    });
    expect(await names({ status: 'ACTIVE', q: 'giang' })).toEqual([]);
    for (let i = 0; i < 25; i++) await owner.addUser({ fullName: 'Hà', password: false });
    const first = await list({ q: 'hà', pageSize: '20' });
    const second = await list({ q: 'hà', pageSize: '20', page: '2' });
    expect([first.total, first.items.length, second.items.length]).toEqual([25, 20, 5]);
    expect(new Set([...first.items, ...second.items].map(({ id }) => id)).size).toBe(25);
  });

  it('shows the department, the status and who owns the company', async () => {
    const id = await addDepartment('Kỹ thuật');
    await owner.db.query('UPDATE users SET department_id = $1 WHERE id = $2', [id, dung.id]);
    expect((await list({ q: 'dũng' })).items).toEqual([
      {
        id: dung.id,
        email: dung.email,
        fullName: 'Dũng',
        roles: ['ORGANIZER'],
        status: 'ACTIVE',
        department: { id, name: 'Kỹ thuật' },
        isOwner: false,
      },
    ]);
    const all = (await list()).items as { id: string; isOwner?: boolean }[];
    expect(all.filter(({ isOwner }) => isOwner).map(({ id }) => id)).toEqual([COMPANY_OWNER]);
  });

  it('lists the departments that can be chosen', async () => {
    const id = await addDepartment('Kỹ thuật');
    await addDepartment('Cũ', 'INACTIVE');
    expect((await call('get', 'departments')).body).toEqual({ items: [{ id, name: 'Kỹ thuật' }] });
  });

  it('TC-6-23 AC-US19-03 is for administrators only', async () => {
    const chi = await addPerson('Chi', ['PARTICIPANT']);
    const before = await row(dung.id);
    for (const { cookie } of [chi, dung]) {
      await call('get', 'users', undefined, cookie).expect(403);
      await call('get', 'departments', undefined, cookie).expect(403);
      await call('get', `users/${dung.id}/upcoming-bookings`, undefined, cookie).expect(403);
      await call('patch', `users/${dung.id}`, { fullName: 'X' }, cookie).expect(403);
      await setStatus(dung.id, 'LOCKED', cookie).expect(403);
    }
    expect(await row(dung.id)).toEqual(before);
  });

  it('TC-6-24 AC-US19-04 locks at once, leaves the meetings, and unlocks', async () => {
    const rooms = await addSharedRooms(owner.db);
    const meeting = { roomId: rooms.hoaCuc.id, expected: 4 };
    const m2 = await addMeeting(owner.db, {
      ...meeting,
      organizerId: dung.id,
      start: '2026-12-29 22:00',
      end: '2026-12-30 01:00',
    });
    await addMeeting(owner.db, {
      ...meeting,
      organizerId: an.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
    });
    const preview = async () =>
      (await call('get', `users/${dung.id}/upcoming-bookings`).expect(200)).body as object;
    expect(await preview()).toMatchObject({ total: 1, items: [{ meetingId: m2 }] });

    const me = () => call('get', 'auth/me', undefined, dung.cookie);
    await me().expect(200);
    expect((await setStatus(dung.id, 'LOCKED').expect(200)).body).toMatchObject({
      id: dung.id,
      status: 'LOCKED',
    });
    expect((await me()).body).toMatchObject({
      code: 'COMPANY_UNAVAILABLE',
      details: { reason: 'PERSON_LOCKED' },
    });
    expect(await preview()).toMatchObject({ total: 1, items: [{ meetingId: m2 }] });
    await setStatus(dung.id, 'ACTIVE').expect(200);
    await me().expect(200);
  });

  it('TC-6-25 AC-US19-04 refuses to lock oneself or the owner of the company', async () => {
    await addPerson('Hà', ['ADMIN']); // so that An is not the last administrator
    const response = await setStatus(an.id, 'LOCKED');
    expect(response.body).toMatchObject({ code: 'INVALID_STATE' });
    for (const status of ['LOCKED', 'INACTIVE']) {
      expect((await setStatus(COMPANY_OWNER, status)).body).toMatchObject({
        code: 'INVALID_STATE',
      });
    }
    expect([await row(an.id), await row(COMPANY_OWNER)]).toMatchObject([
      { status: 'ACTIVE' },
      { status: 'ACTIVE' },
    ]);
  });

  it('BR-15 leaves one administrator when two lock each other together', async () => {
    for (let round = 0; round < 10; round++) {
      await owner.db.query(`DELETE FROM user_roles; UPDATE users SET status = 'ACTIVE'`);
      const [a, b] = [await addPerson('A', ['ADMIN']), await addPerson('B', ['ADMIN'])];
      const answers = await Promise.all([
        setStatus(b.id, 'LOCKED', a.cookie),
        setStatus(a.id, 'LOCKED', b.cookie),
      ]);
      expect(answers.map(({ status }) => status)).toContain(200);
      const active = [await row(a.id), await row(b.id)].filter(
        (person) => (person as { status: string }).status === 'ACTIVE',
      );
      expect(active).toHaveLength(1);
    }
  });

  it('BR-30 somebody who left comes back only through an invitation', async () => {
    await setStatus(dung.id, 'INACTIVE').expect(200);
    const { rows } = await owner.db.query('SELECT deactivated_at FROM users WHERE id = $1', [
      dung.id,
    ]);
    expect(rows).toEqual([{ deactivated_at: NOW }]);
    for (const status of ['ACTIVE', 'LOCKED']) {
      expect((await setStatus(dung.id, status)).body).toMatchObject({ code: 'INVALID_STATE' });
    }
    expect(await row(dung.id)).toMatchObject({ status: 'INACTIVE' });
  });

  it('AC-US20-05 writes each change of status down once', async () => {
    await setStatus(dung.id, 'LOCKED').expect(200);
    await setStatus(dung.id, 'LOCKED').expect(200); // no change
    const { rows } = await owner.db.query(
      'SELECT actor_id, action, target_type, target_id, details FROM audit_logs',
    );
    expect(rows).toEqual([
      {
        actor_id: an.id,
        action: 'PERSON_STATUS_CHANGED',
        target_type: 'USER',
        target_id: dung.id,
        details: { from: 'ACTIVE', to: 'LOCKED' },
      },
    ]);
  });

  it('TC-N2-28 AC-US19-05 changes the name and department, never the email', async () => {
    const departmentId = await addDepartment('Kỹ thuật');
    const edit = (body: object, id = dung.id) => call('patch', `users/${id}`, body);
    const response = await edit({ fullName: ' Dũng Lê ', departmentId }).expect(200);
    expect(response.body).toMatchObject({
      fullName: 'Dũng Lê',
      department: { id: departmentId, name: 'Kỹ thuật' },
    });
    const saved = await row(dung.id);
    expect(saved).toMatchObject({ full_name: 'Dũng Lê', department_id: departmentId });

    const refused = await edit({ fullName: 'Khác', email: 'khac@example.test' });
    expect(refused.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    for (const body of [{}, { fullName: ' ' }, { fullName: 'x'.repeat(201) }]) {
      await edit(body).expect(400);
    }
    await edit({ departmentId: randomUUID() }).expect(404);
    await edit({ departmentId: await addDepartment('Cũ', 'INACTIVE') }).expect(404);
    await edit({ fullName: 'Ai' }, randomUUID()).expect(404);
    expect(await row(dung.id)).toEqual(saved);

    await edit({ departmentId: null }).expect(200);
    expect(await row(dung.id)).toMatchObject({ full_name: 'Dũng Lê', department_id: null });
  });

  it('TC-N2-57 AC-KT02-08 people change their own name in this company, and nothing else', async () => {
    const rename = (body: object) => call('patch', 'auth/me', body, dung.cookie);
    expect((await rename({ fullName: 'Dũng Trần' }).expect(200)).body).toMatchObject({
      id: dung.id,
      fullName: 'Dũng Trần',
      roles: ['ORGANIZER'],
    });
    await rename({ fullName: 'Dũng', roles: ['ADMIN'] }).expect(400);
    await rename({ fullName: '' }).expect(400);
    expect((await call('get', 'auth/me', undefined, dung.cookie)).body).toMatchObject({
      fullName: 'Dũng Trần',
      roles: ['ORGANIZER'],
    });
  });

  it('TC-N2-57 AC-KT02-08 keeps the name in the other company', async () => {
    const other = randomUUID();
    const there = randomUUID();
    await owner.db.query('BEGIN');
    await owner.db.query(
      `INSERT INTO companies (id, name, owner_id, status) VALUES ($1, 'Bến Xanh', $2, 'ACTIVE')`,
      [other, there],
    );
    await owner.db.query(
      `INSERT INTO users (id, company_id, account_id, email, full_name, status)
       VALUES ($1, $2, $3, $4, 'Dũng', 'ACTIVE')`,
      [there, other, dung.accountId, dung.email],
    );
    await owner.db.query('COMMIT');
    await call('patch', 'auth/me', { fullName: 'Dũng Trần' }, dung.cookie).expect(200);
    const { rows } = await owner.db.query('SELECT full_name FROM users WHERE id = $1', [there]);
    expect(rows).toEqual([{ full_name: 'Dũng' }]);
    await owner.db.query('BEGIN');
    await owner.db.query('DELETE FROM users WHERE id = $1', [there]);
    await owner.db.query('DELETE FROM companies WHERE id = $1', [other]);
    await owner.db.query('COMMIT');
  });
});
