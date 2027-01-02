import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCompany } from '../../src/catalog/create-company.js';
import { hashPassword } from '../../src/identity/password.js';
import { PRIVACY_VERSION } from '../../src/identity/privacy.js';
import { insertSession } from '../../src/identity/sessions.js';
import { CompanyDatabases } from '../../src/platform/database/company-databases.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { describeApi } from '../../src/platform/http/openapi.js';
import { api, startApp, WEB } from '../support/app.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, PASSWORD } from '../support/people.js';
import { addDevice, addRoom, addSharedRooms } from '../support/rooms.js';

const NOW = new Date('2026-12-28T14:03:00+07:00');
const HOUR = { startAt: '2026-12-29T14:00:00+07:00', endAt: '2026-12-29T15:00:00+07:00' };
/** Stands in every text of company B that somebody can read, and nowhere in A. */
const MARK = 'Bến';

/** One thing of each kind in a company. */
interface Ids {
  room: string;
  type: string;
  device: string;
  /** Reserved for `meeting`, which `device` is not. */
  heldDevice: string;
  meeting: string;
  person: string;
  /** Of the caller, in `room`, ready to be checked in to. */
  waiting: string;
  /** Of the caller, checked in. */
  running: string;
  /** Planned by `person`, who invited the caller. */
  invited: string;
  department: string;
  invitation: string;
}
interface Call {
  path: string;
  query?: object;
  body?: object;
}

/** Reasons are the same in every company, so no id of them can be foreign. */
const SHARED_REASON = { id: '' };
const SHARED_FIELDS = ['requestKey', 'reasonId'];
const SHARED_ANSWERS = ['get /cancel-reasons'];
/** Their answer names nothing but an id. */
const ID_ANSWERS = ['get /rooms/{id}/check-in-code'];

/**
 * Every endpoint, with a call that works when all the ids belong to the caller's company. The tests
 * swap the ids one by one. A new endpoint, or a new id in an old one, must be added here.
 */
const CALLS: Record<string, (ids: Ids, staffEmail: string) => Call> = {
  'post /auth/login': (_, email) => ({ path: 'auth/login', body: { email, password: PASSWORD } }),
  'post /auth/logout': () => ({ path: 'auth/logout' }),
  'post /auth/logout-all': () => ({ path: 'auth/logout-all' }),
  'post /auth/forgot-password': (_, email) => ({ path: 'auth/forgot-password', body: { email } }),
  // `fill` gives the person a link whose token is their email.
  'post /auth/reset-password': (_, email) => ({
    path: 'auth/reset-password',
    body: { token: email, password: `${PASSWORD} 2` },
  }),
  'post /me/change-password': () => ({
    path: 'me/change-password',
    body: { currentPassword: PASSWORD, newPassword: `${PASSWORD} 2` },
  }),
  // `fill` makes an invitation for each of these three tokens.
  'post /auth/invitation': (_, email) => ({
    path: 'auth/invitation',
    body: { token: `see ${email}` },
  }),
  'post /auth/accept-invitation': (_, email) => ({
    path: 'auth/accept-invitation',
    body: {
      token: `see ${email}`,
      fullName: 'Mới',
      password: PASSWORD,
      privacyVersion: PRIVACY_VERSION,
    },
  }),
  'post /me/accept-invitation': (_, email) => ({
    path: 'me/accept-invitation',
    body: { token: `join ${email}`, privacyVersion: PRIVACY_VERSION },
  }),
  'patch /auth/me': () => ({ path: 'auth/me', body: { fullName: 'Mới' } }),
  'get /meetings/unanswered': () => ({ path: 'meetings/unanswered' }),
  'post /meetings/{id}/participants': ({ waiting, person }) => ({
    path: `meetings/${waiting}/participants`,
    body: { inviteeIds: [person] },
  }),
  'delete /meetings/{id}/participants/{userId}': ({ meeting, person }) => ({
    path: `meetings/${meeting}/participants/${person}`,
  }),
  'put /meetings/{id}/response': ({ invited }) => ({
    path: `meetings/${invited}/response`,
    body: { response: 'ACCEPTED' },
  }),
  'get /users/search': () => ({ path: 'users/search', query: { q: 'dũng' } }),
  'get /departments': () => ({ path: 'departments' }),
  'patch /users/{id}': ({ person, department }) => ({
    path: `users/${person}`,
    body: { fullName: 'Mới', departmentId: department },
  }),
  'put /users/{id}/status': ({ person }) => ({
    path: `users/${person}/status`,
    body: { status: 'LOCKED' },
  }),
  'get /users/{id}/upcoming-bookings': ({ person }) => ({
    path: `users/${person}/upcoming-bookings`,
  }),
  'get /invitations': () => ({ path: 'invitations' }),
  'post /invitations': ({ department }, email) => ({
    path: 'invitations',
    body: { emails: [`new-${email}`], roles: ['ORGANIZER'], departmentId: department },
  }),
  'post /invitations/{id}/resend': ({ invitation }) => ({
    path: `invitations/${invitation}/resend`,
  }),
  'delete /invitations/{id}': ({ invitation }) => ({ path: `invitations/${invitation}` }),
  'get /auth/me': () => ({ path: 'auth/me' }),
  'get /me/companies': () => ({ path: 'me/companies' }),
  'get /users': () => ({ path: 'users' }),
  'put /users/{id}/roles': ({ person }) => ({
    path: `users/${person}/roles`,
    body: { roles: ['PARTICIPANT'] },
  }),
  'get /rooms': () => ({ path: 'rooms' }),
  'post /rooms': () => ({ path: 'rooms', body: { name: 'Hoa Ban', capacity: 4 } }),
  'get /rooms/{id}': ({ room }) => ({ path: `rooms/${room}` }),
  'patch /rooms/{id}': ({ room }) => ({ path: `rooms/${room}`, body: { capacity: 9 } }),
  'put /rooms/{id}/status': ({ room }) => ({
    path: `rooms/${room}/status`,
    body: { status: 'MAINTENANCE' },
  }),
  'get /rooms/{id}/upcoming-bookings': ({ room }) => ({ path: `rooms/${room}/upcoming-bookings` }),
  'get /rooms/availability': ({ type, meeting }) => ({
    path: 'rooms/availability',
    query: { ...HOUR, attendees: 2, excludeMeetingId: meeting, equipment: `${type}:1` },
  }),
  'get /rooms/schedule': () => ({ path: 'rooms/schedule', query: { date: '2026-12-29' } }),
  'get /equipment-types': () => ({ path: 'equipment-types' }),
  'patch /equipment-types/{id}': ({ type }) => ({
    path: `equipment-types/${type}`,
    body: { guide: 'Cắm dây rồi bật.' },
  }),
  'get /equipment': ({ type }) => ({ path: 'equipment', query: { typeId: type } }),
  'post /equipment': ({ type, room }) => ({
    path: 'equipment',
    body: { typeId: type, roomId: room, assetCode: 'WC-100', name: 'Webcam mới' },
  }),
  'patch /equipment/{id}': ({ device }) => ({
    path: `equipment/${device}`,
    body: { name: 'Webcam cũ' },
  }),
  'put /equipment/{id}/room': ({ device, room }) => ({
    path: `equipment/${device}/room`,
    body: { roomId: room },
  }),
  'put /equipment/{id}/status': ({ device }) => ({
    path: `equipment/${device}/status`,
    body: { status: 'MAINTENANCE' },
  }),
  'get /equipment/{id}/upcoming-bookings': ({ heldDevice }) => ({
    path: `equipment/${heldDevice}/upcoming-bookings`,
  }),
  'get /equipment/availability': ({ meeting }) => ({
    path: 'equipment/availability',
    query: { ...HOUR, excludeMeetingId: meeting },
  }),
  'get /house-rules': () => ({ path: 'house-rules' }),
  'put /house-rules': () => ({ path: 'house-rules', body: { content: 'Giữ yên lặng.' } }),
  'get /meetings': () => ({
    path: 'meetings',
    query: { from: '2026-12-29', to: '2026-12-29' },
  }),
  'get /meetings/{id}': ({ meeting }) => ({ path: `meetings/${meeting}` }),
  'get /rooms/{id}/check-in-code': ({ room }) => ({ path: `rooms/${room}/check-in-code` }),
  'post /rooms/{id}/check-in-code': ({ room }) => ({ path: `rooms/${room}/check-in-code` }),
  'post /rooms/{id}/check-in': ({ room, waiting }) => ({
    path: `rooms/${room}/check-in`,
    body: { code: `code-${room}`, meetingId: waiting },
  }),
  'post /meetings/{id}/check-out': ({ running: id }) => ({ path: `meetings/${id}/check-out` }),
  'get /cancel-reasons': () => ({ path: 'cancel-reasons' }),
  'post /meetings/{id}/cancel': ({ meeting }) => ({
    path: `meetings/${meeting}/cancel`,
    body: { reasonId: SHARED_REASON.id },
  }),
  'put /meetings/{id}/organizer': ({ meeting, person }) => ({
    path: `meetings/${meeting}/organizer`,
    body: { version: 1, userId: person },
  }),
  'patch /meetings/{id}': ({ meeting, room, type }) => ({
    path: `meetings/${meeting}`,
    body: { version: 1, ...HOUR, roomId: room, equipment: [{ typeId: type, count: 1 }] },
  }),
  'post /meetings': ({ room, type, person }) => ({
    path: 'meetings',
    body: {
      requestKey: '00000000-0000-4000-8000-000000000001',
      roomId: room,
      title: 'Họp',
      ...HOUR,
      expectedAttendees: 2,
      equipment: [{ typeId: type, count: 1 }],
      inviteeIds: [person],
    },
  }),
};

type Paths = ReturnType<typeof describeApi>['paths'];

/** Where an endpoint takes the id of something in a company. */
function idFields(node: unknown, name = ''): string[] {
  if (typeof node !== 'object' || node === null) return [];
  if (Array.isArray(node)) return node.flatMap((item) => idFields(item, name));
  const { format, pattern, in: place } = node as Record<string, unknown>;
  if (place === 'header' || SHARED_FIELDS.includes(name)) return [];
  if (format === 'uuid' || (typeof pattern === 'string' && pattern.startsWith('^[0-9a-f]{8}'))) {
    return [name];
  }
  const own = (node as { name?: unknown }).name;
  return Object.entries(node).flatMap(([key, child]) =>
    idFields(child, typeof own === 'string' ? own : key),
  );
}

/** The ids in a call that the tests swap: those that change it. */
function idsIn(name: string): (keyof Ids)[] {
  const ids: Ids = {
    room: 'room',
    type: 'type',
    device: 'device',
    heldDevice: 'heldDevice',
    meeting: 'meeting',
    person: 'person',
    waiting: 'waiting',
    running: 'running',
    invited: 'invited',
    department: 'department',
    invitation: 'invitation',
  };
  const text = (changed: Partial<Ids>) => JSON.stringify(CALLS[name]!({ ...ids, ...changed }, ''));
  return (Object.keys(ids) as (keyof Ids)[]).filter((key) => text({ [key]: 'x' }) !== text({}));
}

/** The endpoints that `CALLS` does not try, or not with each of their ids. */
const untested = (paths: Paths) =>
  Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).flatMap(([method, { parameters, requestBody }]) => {
      const name = `${method} ${path.replace('/api/v1', '')}`;
      if (!CALLS[name]) return [name];
      const fields = idFields([parameters, requestBody]);
      return idsIn(name).length === fields.length ? [] : [`${name}: ${fields.join(', ')}`];
    }),
  );

describe('AC-KT19-01 AC-KT19-02 nothing of one company reaches another', () => {
  type Company = Awaited<ReturnType<typeof openCompany>>;
  let running: Awaited<ReturnType<typeof startApp>>;
  let paths: Paths;
  /** An owns A and Giang owns B. */
  let a: Company;
  let b: Company;
  /** Invites the owners of both. */
  let c: Company;

  const cookieFor = async (accountId: string) =>
    `session=${await insertSession(running.app.get(PlatformDatabase), accountId, NOW)}`;

  /** A company with only its owner, made the way the real commands make one. */
  async function openCompany(name: string, owner: string) {
    const accountId = randomUUID();
    const email = `owner-${accountId}@example.test`;
    const { id, ownerId } = await running.app
      .get(PlatformDatabase)
      .transaction()
      .execute(async (trx) => {
        await trx.insertInto('accounts').values({ id: accountId, email }).execute();
        await trx
          .insertInto('user_credentials')
          .values({ account_id: accountId, password_hash: await hashPassword(PASSWORD) })
          .execute();
        return createCompany(trx, { name, owner: { accountId, email, fullName: owner } });
      });
    const data = await connectOwner(running.database.url('meetdibs_owner'), id);
    return { id, ownerId, email, cookie: await cookieFor(accountId), ...data };
  }

  /** Both companies get the same names and codes; `mark` tells whose text it is. */
  async function fill(company: Company, mark: string, webcams: number) {
    const { db, id, ownerId } = company;
    const text = (value: string) => `${mark} ${value}`;
    const room = await addRoom(db, { name: 'Hoa Mai', capacity: 8, location: text('Tầng 2') });
    const devices: string[] = [];
    for (let i = 1; i <= webcams; i += 1) {
      devices.push(await addDevice(db, { type: 'Webcam', code: `WC-00${i}` }));
    }
    await db.query('UPDATE equipment SET name = $2 WHERE company_id = $1', [id, text('Webcam')]);
    const { rows } = await db.query<{ id: string }>(
      `UPDATE equipment_types SET guide = $2 WHERE company_id = $1 AND name = 'Webcam' RETURNING id`,
      [id, text('Webcam')],
    );
    await db.query('UPDATE house_rules SET content = $2 WHERE company_id = $1', [
      id,
      text('Nội quy'),
    ]);
    const staff = await company.addUser({ roles: ['ORGANIZER'], fullName: text('Dũng') });
    await db.query(
      `INSERT INTO account_tokens (account_id, purpose, token_hash, expires_at)
       VALUES ($1, 'RESET_PASSWORD', sha256(convert_to($2, 'UTF8')), '2026-12-28 14:30+07')`,
      [staff.accountId, staff.email],
    );
    const meeting = await addMeeting(db, {
      organizerId: ownerId,
      roomId: room.id,
      title: text('Họp kín'),
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 4,
      deviceIds: [devices[0]!],
      guests: [{ id: staff.id, response: 'PENDING' }],
    });
    // Known in advance, and gone with the room when a test names a room of the other company.
    await db.query(`UPDATE rooms SET check_in_code = 'code-' || id WHERE company_id = $1`, [id]);
    const later = await addRoom(db, { name: 'Hoa Lan', capacity: 8 });
    const today = { organizerId: ownerId, title: text('Họp nay'), expected: 2 };
    const waiting = await addMeeting(db, {
      ...today,
      roomId: room.id,
      start: '2026-12-28 14:00',
      end: '2026-12-28 15:00',
    });
    const running = await addMeeting(db, {
      ...today,
      roomId: later.id,
      start: '2026-12-28 14:00',
      end: '2026-12-28 15:00',
      status: 'CHECKED_IN',
    });
    const invited = await addMeeting(db, {
      ...today,
      guests: [{ id: ownerId, response: 'PENDING' }],
      organizerId: staff.id,
      roomId: later.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
    });
    const invitedTo = async (host: Company, email: string, token: string) =>
      (
        await host.db.query<{ id: string }>(
          `INSERT INTO invitations (email, roles, invited_by, created_at, expires_at, token_hash,
                                    asked_at, status, scheduled_at, sent_at)
           VALUES ($1, '{ORGANIZER}', $2, $4, '2026-12-30', sha256(convert_to($3, 'UTF8')),
                   '{}', 'SENT', $4, $4)
           RETURNING id`,
          [email, host.ownerId, token, NOW],
        )
      ).rows[0]!.id;
    await invitedTo(c, company.email, `join ${staff.email}`);
    const department = await db.query<{ id: string }>(
      'INSERT INTO departments (name) VALUES ($1) RETURNING id',
      [text('Kỹ thuật')],
    );
    const ids: Ids = {
      invited,
      department: department.rows[0]!.id,
      invitation: await invitedTo(company, `see-${staff.email}`, `see ${staff.email}`),
      waiting,
      running,
      room: room.id,
      type: rows[0]!.id,
      device: devices[1]!,
      heldDevice: devices[0]!,
      meeting,
      person: staff.id,
    };
    return { ids, staff };
  }

  beforeAll(async () => {
    running = await startApp({ clock: { now: () => NOW } });
    paths = describeApi(running.app).paths;
    const reasons = await running.app
      .get(CompanyDatabases)
      .open(randomUUID())
      .selectFrom('cancel_reasons')
      .select('id')
      .execute();
    SHARED_REASON.id = reasons[0]!.id;
  });
  afterAll(() => running.stop());

  beforeEach(async () => {
    a = await openCompany('Sao Mai', 'An');
    b = await openCompany('Bến Xanh', `${MARK} Giang`);
    c = await openCompany('Cát Vàng', 'Hà');
    return () => Promise.all([a.db.end(), b.db.end(), c.db.end()]);
  });

  /** What the answer says, without what differs between any two answers. */
  const call = async (
    name: string,
    { path, query, body }: Call,
    cookie: string,
    company: string,
  ) => {
    const method = name.split(' ')[0] as 'get' | 'post' | 'put' | 'patch' | 'delete';
    const response = await api(running.server, company)
      [method](`/api/v1/${path}`)
      .set({ Cookie: cookie, Origin: WEB })
      .query(query ?? {})
      .send(body);
    const answer = { ...(response.body as object), requestId: undefined };
    return { status: response.status, body: answer as { code?: string } };
  };

  /** Every row of a company, also in tables that do not exist yet. */
  const rowsOf = async ({ db, id }: Company) => {
    const tables = await db.query<{ name: string; column: string }>(
      `SELECT table_name AS name, column_name AS column FROM information_schema.columns
       WHERE table_schema = 'public'
         AND (column_name = 'company_id' OR (table_name = 'companies' AND column_name = 'id'))
       ORDER BY 1`,
    );
    const found: Record<string, string[]> = {};
    for (const { name, column } of tables.rows) {
      const { rows } = await db.query<{ row: string }>(
        `SELECT to_jsonb(t)::text AS row FROM "${name}" AS t WHERE "${column}" = $1 ORDER BY 1`,
        [id],
      );
      found[name] = rows.map(({ row }) => row);
    }
    return found;
  };

  it('TC-N1-02 tries every endpoint with each id it takes', () => {
    expect(untested(paths)).toEqual([]);
    const { get } = paths['/api/v1/rooms/{id}']!;
    expect(untested({ '/api/v1/forgotten/{id}': { get: get! } })).toEqual(['get /forgotten/{id}']);
    expect(untested({ '/api/v1/rooms': { get: get! } })).toEqual(['get /rooms: id']);
  });

  it.each(Object.keys(CALLS))('TC-N1-01 TC-N1-04 %s', async (name) => {
    const reads = name.startsWith('get');
    const build = CALLS[name]!;
    const mine = await fill(a, 'Sao', 2);
    const inA = build(mine.ids, mine.staff.email);
    const alone = reads && (await call(name, inA, a.cookie, a.id));

    const theirs = await fill(b, MARK, 9);
    const before = { a: await rowsOf(a), b: await rowsOf(b) };
    const uuids = (rows: object) =>
      JSON.stringify(rows).match(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/g)!;
    const known = new Set(uuids(before.a));
    const secrets = [MARK, ...uuids(before.b).filter((id) => !known.has(id))];
    const leaks = (answer: object) => {
      const text = JSON.stringify(answer);
      return secrets.filter((secret) => text.includes(secret));
    };

    // An uses an id of B: the same answer as for an id that nobody has.
    for (const key of idsIn(name)) {
      const [foreign, unknown] = [
        await call(name, build({ ...mine.ids, [key]: theirs.ids[key] }, ''), a.cookie, a.id),
        await call(name, build({ ...mine.ids, [key]: randomUUID() }, ''), a.cookie, a.id),
      ];
      expect(foreign, key).toEqual(unknown);
      expect(leaks(foreign), key).toEqual([]);
      if (inA.path.includes(mine.ids[key])) {
        expect([foreign.status, foreign.body.code]).toEqual([404, 'NOT_FOUND']);
      } else if (!reads) {
        expect([400, 404], key).toContain(foreign.status);
      }
    }
    // An names company B itself.
    const { parameters } = paths[`/api/v1${name.split(' ')[1]}`]![name.split(' ')[0]!]!;
    if (JSON.stringify(parameters ?? []).includes('Company-Id')) {
      const foreign = await call(name, build(theirs.ids, ''), a.cookie, b.id);
      expect(foreign).toEqual(await call(name, build(theirs.ids, ''), a.cookie, randomUUID()));
      expect(foreign.status).toBe(404);
    }
    expect({ a: await rowsOf(a), b: await rowsOf(b) }).toEqual(before);

    // Work inside A neither shows nor changes anything of B, not even in a total.
    const own = await call(name, inA, a.cookie, a.id);
    expect(own.status).toBeLessThan(300);
    expect(leaks(own)).toEqual([]);
    if (alone) expect(own).toEqual(alone);
    expect(await rowsOf(b)).toEqual(before.b);

    // The call is a real one: with the same ids Giang gets through.
    const giang = await call(name, build(theirs.ids, theirs.staff.email), b.cookie, b.id);
    expect(giang.status).toBeLessThan(300);
    if (reads && !SHARED_ANSWERS.includes(name)) {
      expect(leaks(giang)).toContain(ID_ANSWERS.includes(name) ? theirs.ids.room : MARK);
    }
  });

  it('E1 keeps hourly invitation limits separate for the same email in two companies', async () => {
    const email = 'shared@example.test';
    const invite = (company: Company) =>
      call(
        'post /invitations',
        { path: 'invitations', body: { emails: [email], roles: ['ORGANIZER'] } },
        company.cookie,
        company.id,
      );
    for (let i = 0; i < 3; i++) {
      expect((await invite(a)).body).toMatchObject({ items: [{ result: 'INVITED' }] });
      const { rows } = await a.db.query<{ id: string }>(
        'SELECT id FROM invitations WHERE email=$1 AND company_id=$2',
        [email, a.id],
      );
      expect(
        (
          await call(
            'delete /invitations/{id}',
            { path: `invitations/${rows[0]!.id}` },
            a.cookie,
            a.id,
          )
        ).status,
      ).toBe(204);
    }
    expect((await invite(a)).body).toMatchObject({ items: [{ result: 'RATE_LIMITED' }] });
    expect((await invite(b)).body).toMatchObject({ items: [{ result: 'INVITED' }] });
  });

  it('TC-N1-03 books nothing in a room of another company', async () => {
    const mine = await fill(a, 'Sao', 2);
    const theirs = await fill(b, MARK, 2);
    const before = [await rowsOf(a), await rowsOf(b)];
    const dung = await cookieFor(mine.staff.accountId);
    const wanted = CALLS['post /meetings']!({ ...mine.ids, room: theirs.ids.room }, '');
    const answer = await call('post /meetings', wanted, dung, a.id);
    expect([answer.status, answer.body.code]).toEqual([404, 'NOT_FOUND']);
    expect([await rowsOf(a), await rowsOf(b)]).toEqual(before);
  });

  it('TC-N1-04 counts and finds only what the company has', async () => {
    await addSharedRooms(a.db);
    const cookies: string[] = [a.cookie];
    for (const fullName of ['Bình', 'Chi', 'Dũng']) {
      cookies.push(await cookieFor((await a.addUser({ fullName })).accountId));
    }
    await fill(b, MARK, 9);
    const total = async (path: string, cookie = a.cookie, q?: string) => {
      const answer = await call('get', { path, query: { q } }, cookie, a.id);
      const { items, total } = answer.body as { items: unknown[]; total: number };
      expect(items).toHaveLength(total);
      return total;
    };
    // Phòng Cũ is retired: administrators still see it, nobody else does.
    expect([await total('rooms'), await total('rooms', cookies[1])]).toEqual([7, 6]);
    expect([await total('equipment'), await total('users')]).toEqual([3, 4]);
    expect([
      await total('equipment', a.cookie, 'Giang'),
      await total('equipment', a.cookie, MARK),
    ]).toEqual([0, 0]);
  });

  it('TC-N1-04 counts only maintenance in the selected company', async () => {
    const request = { path: 'equipment', query: { status: 'MAINTENANCE' } };
    await addDevice(a.db, { type: 'Webcam', code: 'Sao', status: 'MAINTENANCE' });
    const alone = await call('get', request, a.cookie, a.id);
    expect(alone.body).toMatchObject({ total: 1, items: [{ assetCode: 'Sao' }] });
    await addDevice(b.db, { type: 'Webcam', code: MARK, status: 'MAINTENANCE' });
    expect(await call('get', request, a.cookie, a.id)).toEqual(alone);
  });

  it('TC-N1-05 suggests the next asset code of the company', async () => {
    await fill(a, 'Sao', 2);
    await fill(b, MARK, 9);
    const { body } = await call('get', { path: 'equipment-types' }, a.cookie, a.id);
    const { items } = body as { items: { name: string; nextAssetCode: string }[] };
    expect(items.find(({ name }) => name === 'Webcam')!.nextAssetCode).toBe('WC-003');
  });
});
