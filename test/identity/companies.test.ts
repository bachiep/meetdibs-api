import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createCompany } from '../../src/catalog/create-company.js';
import { insertSession } from '../../src/identity/sessions.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp, WEB } from '../support/app.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';
import { addRoom } from '../support/rooms.js';

const NOW = new Date('2026-12-28T14:03:00+07:00');

/** The people of the test cases: An and Dũng work for A, Giang for B, Bình for both. */
describe('KT-19 one person, several companies', () => {
  type Company = Awaited<ReturnType<typeof openCompany>>;
  let running: Awaited<ReturnType<typeof startApp>>;
  let a: Company;
  let b: Company;
  let binh: { accountId: string; email: string; cookie: string };
  let dung: { cookie: string };
  let binhInA: string;
  let binhInB: string;

  const cookieFor = async (accountId: string) =>
    `session=${await insertSession(running.app.get(PlatformDatabase), accountId, NOW)}`;

  /** A company with its owner and the room Hoa Mai, made the way the real commands make one. */
  async function openCompany(name: string) {
    const platform = running.app.get(PlatformDatabase);
    const accountId = randomUUID();
    const email = `owner-${accountId}@example.test`;
    const { id, ownerId } = await platform.transaction().execute(async (trx) => {
      await trx.insertInto('accounts').values({ id: accountId, email }).execute();
      return createCompany(trx, { name, owner: { accountId, email, fullName: name } });
    });
    const data = await connectOwner(running.database.url('meetdibs_owner'), id);
    const room = await addRoom(data.db, { name: 'Hoa Mai', capacity: 8 });
    return { id, ownerId, roomId: room.id, cookie: await cookieFor(accountId), ...data };
  }

  beforeAll(async () => {
    running = await startApp({ clock: { now: () => NOW } });
  });
  afterAll(() => running.stop());

  beforeEach(async () => {
    a = await openCompany('Sao Mai');
    b = await openCompany('Bến Xanh');
    const inA = await a.addUser({ roles: ['ORGANIZER'], fullName: 'Bình' });
    binhInA = inA.id;
    binh = { ...inA, cookie: await cookieFor(inA.accountId) };
    binhInB = (await b.addUser({ roles: ['PARTICIPANT'], fullName: 'Bình', account: inA })).id;
    const { accountId } = await a.addUser({ roles: ['ORGANIZER'], fullName: 'Dũng' });
    dung = { cookie: await cookieFor(accountId) };
    return () => Promise.all([a.db.end(), b.db.end()]);
  });

  const get = (path: string, { cookie }: { cookie: string }, company: string) =>
    api(running.server, company).get(`/api/v1/${path}`).set('Cookie', cookie);
  const send = (
    method: 'post' | 'put',
    path: string,
    { cookie }: { cookie: string },
    company: string,
    body: object,
  ) =>
    api(running.server, company)
      [method](`/api/v1/${path}`)
      .set({ Cookie: cookie, Origin: WEB })
      .send(body);
  const book = (person: { cookie: string }, company: string, roomId: string, hour = 14, day = 29) =>
    send('post', 'meetings', person, company, {
      requestKey: randomUUID(),
      roomId,
      title: 'Họp',
      startAt: `2026-12-${day}T${String(hour).padStart(2, '0')}:00:00+07:00`,
      endAt: `2026-12-${day}T${String(hour).padStart(2, '0')}:30:00+07:00`,
      expectedAttendees: 2,
    });
  const meetingsIn = async ({ db, id }: Company) =>
    (await db.query('SELECT id FROM meetings WHERE company_id = $1', [id])).rowCount;
  const codeOf = (response: { status: number; body: unknown }) => [
    response.status,
    (response.body as { code?: string }).code,
  ];
  const giveRole = (company: Company, userId: string, role: Role) =>
    company.db.query(
      'INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = $2',
      [userId, role],
    );

  it('TC-N1-06 AC-KT19-03 lets two companies use the same room name, each only once', async () => {
    const add = (company: Company, name: string) =>
      send('post', 'rooms', company, company.id, { name, capacity: 4 });
    await add(a, 'Phòng Họp 1').expect(201);
    await add(b, 'phòng họp 1').expect(201);
    expect((await add(a, 'PHÒNG HỌP 1').expect(400)).body).toMatchObject({
      details: { fields: [{ path: 'name', reason: 'taken' }] },
    });
  });

  it('TC-N1-07 AC-KT19-03 books rooms of the same name at the same moment', async () => {
    const answers = await Promise.all([
      book(dung, a.id, a.roomId),
      book({ cookie: b.cookie }, b.id, b.roomId),
    ]);
    expect(answers.map(({ status }) => status)).toEqual([201, 201]);
  });

  it('TC-N1-08 AC-KT19-04 never mixes two companies open in one session', async () => {
    await giveRole(b, binhInB, 'ORGANIZER');
    const companies = [a, b];
    const answers = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        const company = companies[i % 2]!;
        const rooms = await get('rooms', binh, company.id).expect(200);
        const { items } = rooms.body as { items: { id: string }[] };
        const meeting = await book(binh, company.id, items[0]!.id, 7 + Math.floor(i / 2));
        return {
          rooms: items.map(({ id }) => id),
          expected: company.roomId,
          status: meeting.status,
        };
      }),
    );
    for (const { rooms, expected, status } of answers) {
      expect([rooms, status]).toEqual([[expected], 201]);
    }
    expect([await meetingsIn(a), await meetingsIn(b)]).toEqual([10, 10]);
    const wrong = await a.db.query(
      `SELECT m.id FROM meetings m JOIN room_bookings r ON r.meeting_id = m.id JOIN rooms ON rooms.id = r.room_id
       WHERE m.company_id <> rooms.company_id OR m.organizer_id <> CASE m.company_id WHEN $1 THEN $2::uuid ELSE $3::uuid END
         AND m.company_id IN ($1, $4)`,
      [a.id, binhInA, binhInB, b.id],
    );
    expect(wrong.rows).toEqual([]);
  });

  it('TC-N1-10 AC-KT19-05 refuses a request that does not name a company of the person', async () => {
    const answers = [];
    for (const company of ['', 'abc', randomUUID(), b.id]) {
      answers.push(codeOf(await book(dung, company, a.roomId)));
    }
    expect(answers).toEqual([
      [400, 'VALIDATION_FAILED'],
      [400, 'VALIDATION_FAILED'],
      [404, 'NOT_FOUND'],
      [404, 'NOT_FOUND'],
    ]);
    const [unknown, foreign] = [
      await get('rooms', dung, randomUUID()),
      await get('rooms', dung, b.id),
    ].map(({ body }) => ({ ...(body as object), requestId: undefined }));
    expect(foreign).toEqual(unknown);
    expect([await meetingsIn(a), await meetingsIn(b)]).toEqual([0, 0]);
  });

  it('tells a tab opened before companies existed to load again', async () => {
    const response = await api(running.server, '').get('/api/v1/rooms').set('Cookie', binh.cookie);
    expect(response.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      message: 'Trang này đã cũ. Vui lòng tải lại trang.',
    });
  });

  it('TC-N1-11 AC-KT19-05 does not find a room of A while working in B', async () => {
    await giveRole(b, binhInB, 'ORGANIZER');
    expect(codeOf(await book(binh, b.id, a.roomId))).toEqual([404, 'NOT_FOUND']);
    expect(codeOf(await get(`rooms/${a.roomId}`, binh, b.id))).toEqual([404, 'NOT_FOUND']);
    expect([await meetingsIn(a), await meetingsIn(b)]).toEqual([0, 0]);
  });

  it('TC-N1-12 AC-KT19-06 uses the roles of the company in question', async () => {
    await book(binh, a.id, a.roomId).expect(201);
    expect(codeOf(await book(binh, b.id, b.roomId))).toEqual([403, 'FORBIDDEN']);
  });

  it('TC-N1-13 AC-KT19-06 changes roles in one company only', async () => {
    await send('put', `users/${binhInA}/roles`, a, a.id, { roles: ['ADMIN'] }).expect(200);
    await get('users', binh, a.id).expect(200);
    expect(codeOf(await get('users', binh, b.id))).toEqual([403, 'FORBIDDEN']);
    expect((await get('auth/me', binh, b.id)).body).toMatchObject({
      id: binhInB,
      roles: ['PARTICIPANT'],
    });
  });

  it('TC-N1-14 AC-KT19-07 AC-KT01-04 locks someone out of one company at once', async () => {
    await get('rooms', binh, a.id).expect(200);
    await a.db.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [binhInA]);
    const refused = await get('rooms', binh, a.id).expect(403);
    expect(refused.body).toMatchObject({
      code: 'COMPANY_UNAVAILABLE',
      details: { reason: 'PERSON_LOCKED' },
    });
    await get('rooms', binh, b.id).expect(200);
    expect((await get('me/companies', binh, '')).body).toEqual({
      items: [
        { id: b.id, name: 'Bến Xanh', unavailable: null },
        { id: a.id, name: 'Sao Mai', unavailable: 'PERSON_LOCKED' },
      ],
    });
  });

  it.each([
    [`status = 'SUSPENDED'`, 'COMPANY_SUSPENDED'],
    [`status = 'REJECTED'`, 'COMPANY_REJECTED'],
    [`status = 'CLOSED', closed_at = now(), status_before_close = 'ACTIVE'`, 'COMPANY_CLOSED'],
  ])('AC-KT23-08 keeps everyone out of a company with %s', async (change, reason) => {
    await a.db.query(`UPDATE companies SET ${change} WHERE id = $1`, [a.id]);
    const refused = await get('rooms', a, a.id).expect(403);
    expect(refused.body).toMatchObject({ code: 'COMPANY_UNAVAILABLE', details: { reason } });
    await get('rooms', binh, b.id).expect(200);
  });

  it('TC-N1-16 AC-KT19-07 keeps the person in B after A made them anonymous', async () => {
    const kept = await book(binh, a.id, a.roomId).expect(201);
    await a.db.query(
      `UPDATE users SET status = 'INACTIVE', deactivated_at = now(), anonymized_at = now(), account_id = NULL,
              full_name = 'Người dùng cũ', email = id || '@anonymized.invalid' WHERE id = $1`,
      [binhInA],
    );
    const login = await api(running.server, '')
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email: binh.email, password: PASSWORD })
      .expect(200);
    expect(login.body).toEqual({ items: [{ id: b.id, name: 'Bến Xanh', unavailable: null }] });
    expect(codeOf(await get('rooms', binh, a.id))).toEqual([404, 'NOT_FOUND']);
    expect((await get('auth/me', binh, b.id)).body).toMatchObject({
      email: binh.email,
      fullName: 'Bình',
    });
    const { id } = kept.body as { id: string };
    expect((await get(`meetings/${id}`, a, a.id)).body).toMatchObject({
      id,
      organizer: { fullName: 'Người dùng cũ' },
    });
  });

  it('TC-N1-17 BR-15 counts the administrators of one company only', async () => {
    const answer = await send('put', `users/${a.ownerId}/roles`, a, a.id, { roles: ['ORGANIZER'] });
    expect(codeOf(answer)).toEqual([409, 'INVALID_STATE']);
  });

  it('does not make changes of administrators wait for another company', async () => {
    await b.db.query('BEGIN');
    await b.db.query('SELECT id FROM companies WHERE id = $1 FOR UPDATE', [b.id]);
    try {
      await send('put', `users/${binhInA}/roles`, a, a.id, { roles: ['ADMIN'] }).expect(200);
    } finally {
      await b.db.query('ROLLBACK');
    }
  });

  it('lets an account without any company sign in and see an empty list', async () => {
    const accountId = randomUUID();
    await a.db.query('INSERT INTO accounts (id, email) VALUES ($1, $2)', [
      accountId,
      `${accountId}@example.test`,
    ]);
    const alone = { cookie: await cookieFor(accountId) };
    expect((await get('me/companies', alone, '').expect(200)).body).toEqual({ items: [] });
    expect((await api(running.server, '').get('/api/v1/me/companies')).status).toBe(401);
  });
});
