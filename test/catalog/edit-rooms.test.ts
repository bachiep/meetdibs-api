import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, startApp, WEB } from '../support/app.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';
import { addSharedRooms } from '../support/rooms.js';

const TAKEN = {
  code: 'VALIDATION_FAILED',
  details: { fields: [{ path: 'name', reason: 'taken' }] },
};

describe('US-11 adding and changing rooms', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let rooms: Awaited<ReturnType<typeof addSharedRooms>>;
  let admin: string;

  const signInAs = async (role: Role) => {
    const { email } = await owner.addUser({ roles: [role] });
    const response = await api(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email, password: PASSWORD })
      .expect(200);
    return response.get('Set-Cookie')![0]!.split(';')[0]!;
  };
  const add = (body: object, cookie = admin) =>
    api(running.server).post('/api/v1/rooms').set('Origin', WEB).set('Cookie', cookie).send(body);
  const change = (id: string, body: object, cookie = admin) =>
    api(running.server)
      .patch(`/api/v1/rooms/${id}`)
      .set('Origin', WEB)
      .set('Cookie', cookie)
      .send(body);
  const saved = async () =>
    (
      await owner.db.query(
        'SELECT id, name, location, capacity, description, status, check_in_code FROM rooms ORDER BY id',
      )
    ).rows as { id: string; name: string }[];

  beforeAll(async () => {
    running = await startApp();
    owner = await connectOwner(running.database.url('meetdibs_owner'));
    admin = await signInAs('ADMIN');
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    await owner.db.query(
      'TRUNCATE rooms, equipment, equipment_types CASCADE; UPDATE companies SET max_rooms=DEFAULT',
    );
    rooms = await addSharedRooms(owner.db);
  });

  it('AC-KT21-03 serializes the last room slot, including maintenance and reactivation', async () => {
    const other = await signInAs('ADMIN');
    await owner.db.query("UPDATE rooms SET status='MAINTENANCE' WHERE id=$1", [rooms.hoaMai.id]);
    await owner.db.query("UPDATE rooms SET status='INACTIVE' WHERE id=$1", [rooms.hoaDao.id]);
    await owner.db.query(
      "UPDATE companies SET max_rooms=(SELECT count(*)+1 FROM rooms WHERE status <> 'INACTIVE')",
    );
    try {
      const responses = await Promise.all([
        add({ name: 'Extra A', capacity: 6 }),
        add({ name: 'Extra B', capacity: 6 }, other),
      ]);
      expect(responses.map((r) => r.status).sort()).toEqual([201, 409]);
      expect(responses.find((r) => r.status === 409)?.body).toMatchObject({
        code: 'QUOTA_REACHED',
        details: { remaining: 0 },
      });
      const status = (id: string, value: string) =>
        api(running.server)
          .put(`/api/v1/rooms/${id}/status`)
          .set({ Cookie: admin, Origin: WEB })
          .send({ status: value });
      await status(rooms.hoaDao.id, 'ACTIVE').expect(409);
      await status(rooms.hoaMai.id, 'ACTIVE').expect(200);
      await status(rooms.hoaMai.id, 'INACTIVE').expect(200);
      await status(rooms.hoaDao.id, 'MAINTENANCE').expect(200);
    } finally {
      await owner.db.query('UPDATE companies SET max_rooms=DEFAULT');
    }
  });

  it('AC-US11-01 adds a room, without the spaces around its name', async () => {
    const added = await add({ name: ' Hoa Huệ ', capacity: 5 }).expect(201);
    const { id, ...rest } = added.body as { id: string };
    expect(rest).toEqual({
      name: 'Hoa Huệ',
      location: null,
      capacity: 5,
      description: null,
      status: 'ACTIVE',
      equipment: [],
    });
    expect((await saved()).find((room) => room.id === id)?.name).toBe('Hoa Huệ');
  });

  it('AC-US11-01 limits the length of the name', async () => {
    for (const name of ['', '   ', 'a'.repeat(101)]) {
      const answer = await add({ name, capacity: 5 }).expect(400);
      expect(answer.body).toMatchObject({ details: { fields: [{ path: 'name' }] } });
    }
    await add({ name: 'a'.repeat(100), capacity: 5 }).expect(201);
  });

  it('AC-US11-01 refuses a name in use, whatever the spaces and capitals', async () => {
    const before = await saved();
    for (const name of ['Hoa Mai', ' Hoa Mai ', 'hoa mai', 'HOA ĐÀO']) {
      expect((await add({ name, capacity: 5 }).expect(400)).body).toMatchObject(TAKEN);
      const answer = await change(rooms.hoaLan.id, { name }).expect(400);
      expect(answer.body).toMatchObject(TAKEN);
    }
    expect(await saved()).toEqual(before);
  });

  it('AC-US11-01 accepts 1 to 1000 seats', async () => {
    for (const capacity of [-1, 0, 1001, 1.5]) {
      const answer = await add({ name: 'Hoa Huệ', capacity }).expect(400);
      expect(answer.body).toMatchObject({ details: { fields: [{ path: 'capacity' }] } });
    }
    await add({ name: 'Nhỏ', capacity: 1 }).expect(201);
    await add({ name: 'Lớn', capacity: 1000 }).expect(201);
  });

  it('AC-US11-01 lets one of two administrators adding the same name win', async () => {
    // Ten successful creations need ten free slots, plus one for the duplicate-name check.
    await owner.db.query('UPDATE companies SET max_rooms=(SELECT count(*)+11 FROM rooms)');
    for (let round = 0; round < 10; round++) {
      const name = `Hoa Huệ ${round}`;
      const answers = await Promise.all([
        add({ name, capacity: 5 }),
        add({ name: name.toUpperCase(), capacity: 5 }),
      ]);
      expect(answers.map(({ status }) => status).sort()).toEqual([201, 400]);
      expect(answers.find(({ status }) => status === 400)!.body).toMatchObject(TAKEN);
    }
  });

  it('does not take a status or a check-in code', async () => {
    const before = await saved();
    for (const extra of [{ status: 'INACTIVE' }, { checkInCode: 'x'.repeat(32) }]) {
      await change(rooms.hoaMai.id, { capacity: 9, ...extra }).expect(400);
      await add({ name: 'Hoa Huệ', capacity: 5, ...extra }).expect(400);
    }
    expect(await saved()).toEqual(before);
  });

  it('AC-US11-01 changes only what was sent, and a room may keep its own name', async () => {
    const answer = await change(rooms.hoaLan.id, { name: 'Hoa Lan', location: 'Tầng 5' });
    expect(answer.body).toMatchObject({
      name: 'Hoa Lan',
      location: 'Tầng 5',
      capacity: 6,
      description: 'Cạnh thang máy',
      equipment: [{ type: 'Máy chiếu', count: 1 }],
    });
    const cleared = await change(rooms.hoaLan.id, { description: null }).expect(200);
    expect(cleared.body).toMatchObject({ location: 'Tầng 5', description: null });
  });

  it('refuses an empty change and a room that does not exist', async () => {
    await change(rooms.hoaLan.id, {}).expect(400);
    const answer = await change(randomUUID(), { capacity: 5 }).expect(404);
    expect(answer.body).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('AC-US11-05 is for administrators only', async () => {
    const before = await saved();
    const callers = [
      { cookie: await signInAs('ORGANIZER'), status: 403, code: 'FORBIDDEN' },
      { cookie: await signInAs('PARTICIPANT'), status: 403, code: 'FORBIDDEN' },
      { cookie: '', status: 401, code: 'UNAUTHENTICATED' },
    ];
    for (const { cookie, status, code } of callers) {
      const added = await add({ name: 'Hoa Huệ', capacity: 5 }, cookie).expect(status);
      const changed = await change(rooms.hoaMai.id, { capacity: 9 }, cookie).expect(status);
      expect([added.body, changed.body]).toMatchObject([{ code }, { code }]);
    }
    expect(await saved()).toEqual(before);
  });
});
