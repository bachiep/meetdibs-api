import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startApp, WEB } from '../support/app.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';
import { addDevice, addRoom, addSharedRooms } from '../support/rooms.js';

interface Found {
  rooms: {
    id: string;
    name: string;
    status: string;
    builtIn: { type: string; count: number }[];
    toBring: { type: string; count: number }[];
  }[];
  noneBecause: string | null;
}
interface Person {
  id: string;
  cookie: string;
}

describe('US-07 finding a free room', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let rooms: Awaited<ReturnType<typeof addSharedRooms>>;
  let an: Person;
  let binh: Person;
  let dung: Person;
  let chi: Person;
  let m1: string;
  let w1: string;
  const types: Record<string, string> = {};

  const signIn = async (role: Role, fullName: string): Promise<Person> => {
    const { id, email } = await owner.addUser({ roles: [role], fullName });
    const response = await request(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id, cookie: response.get('Set-Cookie')![0]!.split(';')[0]! };
  };
  const ask = (query: object, person = chi) =>
    request(running.server)
      .get('/api/v1/rooms/availability')
      .query(query)
      .set('Cookie', person.cookie);

  /** Times are Vietnam time; a time without a day is on D, 29/12/2026. */
  const at = (time: string) =>
    `${time.includes(' ') ? time.replace(' ', 'T') : `2026-12-29T${time}`}:00+07:00`;
  const find = async (start: string, end: string, attendees: number, more = {}, person = chi) => {
    const query = { startAt: at(start), endAt: at(end), attendees, ...more };
    const { rooms: found, noneBecause } = (await ask(query, person).expect(200)).body as Found;
    return noneBecause ?? found.map(({ name }) => name);
  };

  beforeAll(async () => {
    running = await startApp({ clock: { now: () => new Date('2026-12-28T14:03:00+07:00') } });
    owner = await connectOwner(running.database.url('meetdibs_owner'));
    an = await signIn('ADMIN', 'An');
    binh = await signIn('ORGANIZER', 'Bình');
    dung = await signIn('ORGANIZER', 'Dũng');
    chi = await signIn('PARTICIPANT', 'Chi');
    const list = await owner.db.query<{ id: string; name: string }>(
      'SELECT id, name FROM equipment_types',
    );
    for (const { id, name } of list.rows) types[name] = id;
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    await owner.db.query('TRUNCATE rooms, equipment, meetings CASCADE');
    rooms = await addSharedRooms(owner.db);
    w1 = await addDevice(owner.db, { type: 'Webcam', code: 'W1' });
    await addDevice(owner.db, { type: 'Webcam', code: 'W2' });
    await addDevice(owner.db, { type: 'Máy chiếu', code: 'P1' });
    m1 = await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaMai.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 6,
      deviceIds: [w1],
    });
    await addMeeting(owner.db, {
      organizerId: dung.id,
      roomId: rooms.hoaCuc.id,
      start: '2026-12-29 22:00',
      end: '2026-12-30 01:00',
      expected: 9,
    });
    await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaSen.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 5,
      status: 'CANCELLED',
    });
  });

  it('TC-2-39 AC-US07-01 lists rooms that are open, large enough and free', async () => {
    // Hoa Mai is busy until 10:00 sharp, which does not count as an overlap.
    expect(await find('10:00', '11:00', 5)).toEqual(['Hoa Lan', 'Hoa Sen', 'Hoa Mai', 'Hoa Cúc']);
  });

  it('TC-2-39 answers with the same room as the room page, never the check-in code', async () => {
    const query = { startAt: at('10:00'), endAt: at('11:00'), attendees: 5 };
    const answer = await ask(query).expect(200);
    const page = await request(running.server)
      .get(`/api/v1/rooms/${rooms.hoaLan.id}`)
      .set('Cookie', chi.cookie)
      .expect(200);
    expect((answer.body as Found).rooms[0]).toEqual({
      ...(page.body as object),
      builtIn: [],
      toBring: [],
    });
    expect(answer.text).not.toContain(rooms.hoaLan.checkInCode);
  });

  it('TC-2-40 AC-US07-01 leaves out a busy room, not one whose meeting was cancelled', async () => {
    expect(await find('09:00', '10:00', 5)).toEqual(['Hoa Lan', 'Hoa Sen', 'Hoa Cúc']);
  });

  it.each([
    ['08:00', '09:00', true],
    ['09:45', '10:30', false],
    ['09:15', '09:30', false],
    ['08:00', '12:00', false],
  ])('TC-2-41 AC-US07-01 from %s to %s, Hoa Mai is free: %s', async (start, end, isFree) => {
    expect((await find(start, end, 5)).includes('Hoa Mai')).toBe(isFree);
  });

  it.each([
    ['nobody came', "status = 'NO_SHOW', released_at = now()"],
    [
      'everyone left early',
      `status = 'CHECKED_OUT', checked_in_at = now(), checked_in_by = $2,
       checked_out_at = now(), released_at = now()`,
    ],
  ])('TC-2-42 AC-US07-01 frees the room when %s', async (_reason, change) => {
    const values = change.includes('$2') ? [m1, binh.id] : [m1];
    await owner.db.query(`UPDATE room_bookings SET ${change} WHERE meeting_id = $1`, values);
    expect(await find('09:00', '10:00', 5)).toContain('Hoa Mai');
  });

  it('TC-2-41 AC-US07-01 a meeting going on keeps its room busy', async () => {
    await owner.db.query(
      `UPDATE room_bookings SET status = 'CHECKED_IN', checked_in_at = now(), checked_in_by = $2
       WHERE meeting_id = $1`,
      [m1, binh.id],
    );
    expect(await find('09:00', '10:00', 5)).not.toContain('Hoa Mai');
  });

  it('TC-2-43 AC-US07-02 a meeting past midnight keeps the room busy the next day', async () => {
    expect(await find('2026-12-30 00:30', '2026-12-30 01:30', 9)).toBe('BUSY');
    expect(await find('2026-12-30 01:00', '2026-12-30 02:00', 9)).toEqual(['Hoa Cúc']);
  });

  it('TC-2-44 AC-US07-04 says why there is no room', async () => {
    expect(await find('22:00', '23:00', 11)).toBe('TOO_SMALL');
    expect(await find('22:00', '23:00', 9)).toBe('BUSY');
  });

  it('TC-2-44 AC-US07-04 a large room that is closed does not count as busy', async () => {
    await addRoom(owner.db, { name: 'Hội trường', capacity: 50, status: 'MAINTENANCE' });
    expect(await find('22:00', '23:00', 11)).toBe('TOO_SMALL');
  });

  it('TC-2-15 AC-US11-02 a room under maintenance takes no new meetings', async () => {
    await request(running.server)
      .put(`/api/v1/rooms/${rooms.hoaMai.id}/status`)
      .set('Origin', WEB)
      .set('Cookie', an.cookie)
      .send({ status: 'MAINTENANCE' })
      .expect(200);
    expect(await find('10:00', '11:00', 5)).toEqual(['Hoa Lan', 'Hoa Sen', 'Hoa Cúc']);
  });

  it('TC-2-47 AC-US07-05 a meeting being moved does not stand in its own way', async () => {
    const own = { excludeMeetingId: m1 };
    expect(await find('09:30', '10:30', 8, own, binh)).toEqual(['Hoa Mai', 'Hoa Cúc']);
    expect(await find('09:30', '10:30', 8, own, an)).toEqual(['Hoa Mai', 'Hoa Cúc']);
    expect(await find('09:30', '10:30', 8, {}, binh)).toEqual(['Hoa Cúc']);
  });

  it('TC-2-49 AC-US07-05 does not reveal whether the meeting of someone else exists', async () => {
    const answers = await Promise.all(
      [m1, randomUUID()].map(async (excludeMeetingId) => {
        const query = { startAt: at('09:30'), endAt: at('10:30'), attendees: 8, excludeMeetingId };
        const answer = await ask(query, dung).expect(404);
        return { ...(answer.body as object), requestId: '' };
      }),
    );
    expect(answers[0]).toMatchObject({ code: 'NOT_FOUND' });
    expect(answers[0]).toEqual(answers[1]);
  });

  it.each([
    [0, 400],
    [1, 200],
    [1.5, 400],
    [undefined, 400],
    [1000, 200],
    [1001, 400],
  ])('TC-2-50 AC-US07-01 for %s people answers %i', async (attendees, status) => {
    await ask({ startAt: at('10:00'), endAt: at('11:00'), attendees }).expect(status);
  });

  it.each([
    ['ends before it starts', at('11:00'), at('10:00')],
    ['no time zone', '2026-12-29T10:00:00', '2026-12-29T11:00:00'],
    ['no such day', at('2027-02-30 10:00'), at('2027-02-30 11:00')],
  ])('TC-2-38 AC-US07-03 refuses a time that makes no sense: %s', async (_why, startAt, endAt) => {
    const answer = await ask({ startAt, endAt, attendees: 5 }).expect(400);
    expect(answer.body).toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('TC-2-33 AC-US07-03 names the field and the rule', async () => {
    const query = { startAt: at('2026-12-28 13:45'), endAt: at('2026-12-28 23:00'), attendees: 5 };
    const answer = await ask(query).expect(400);
    expect(answer.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        fields: [
          { path: 'startAt', reason: 'IN_PAST' },
          { path: 'endAt', reason: 'TOO_LONG' },
        ],
      },
    });
  });

  /** For example `needs(['Webcam', 2])`. */
  const needs = (...kinds: [type: string, count: number][]) => ({
    equipment: kinds.map(([type, count]) => `${types[type]}:${count}`),
  });
  const need = (type: string, count: number) => needs([type, count]);
  const setDevice = (code: string, status: string) =>
    owner.db.query('UPDATE equipment SET status = $2 WHERE asset_code = $1', [code, status]);

  it('TC-2-51 AC-US26-01 does not take what is built into another room', async () => {
    expect(await find('10:00', '11:00', 5, need('Màn hình TV', 1))).toEqual(['Hoa Sen']);
  });

  it('TC-2-52 AC-US26-02 puts the room that has it built in before an equal one', async () => {
    const found = ['Hoa Lan', 'Hoa Sen', 'Hoa Mai', 'Hoa Cúc'];
    expect(await find('10:00', '11:00', 5, need('Máy chiếu', 1))).toEqual(found);
    // Hoa Lan also comes first by name, so ask for what is built into Hoa Sen instead.
    await addDevice(owner.db, { type: 'Màn hình TV', code: 'TV-1' });
    expect(await find('10:00', '11:00', 5, need('Màn hình TV', 1))).toEqual([
      'Hoa Sen',
      'Hoa Lan',
      'Hoa Mai',
      'Hoa Cúc',
    ]);
  });

  it('TC-2-53 AC-US26-01 adds a movable device to what is built in', async () => {
    const found = ['Hoa Lan', 'Hoa Cúc'];
    expect(await find('10:00', '11:00', 5, need('Máy chiếu', 2))).toEqual(found);
    expect(await find('10:00', '11:00', 5, need('Máy chiếu', 3))).toBe('NO_EQUIPMENT');
  });

  it('TC-2-54 AC-US26-04 does not count a device that is taken at that time', async () => {
    const free = ['Hoa Lan', 'Hoa Sen', 'Hoa Cúc'];
    expect(await find('09:00', '10:00', 5, need('Webcam', 1))).toEqual(free);
    expect(await find('09:00', '10:00', 5, need('Webcam', 2))).toBe('NO_EQUIPMENT');
    // W1 comes back at 10:00 sharp.
    expect(await find('10:00', '11:00', 5, need('Webcam', 2))).toHaveLength(4);
  });

  it('TC-2-43 TC-2-54 keeps the room and webcam until the end of an eight-hour meeting', async () => {
    await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaMai.id,
      start: '2026-12-29 20:00',
      end: '2026-12-30 04:00',
      expected: 6,
      deviceIds: [w1],
    });

    const lastSlot = '2026-12-30 03:45';
    const end = '2026-12-30 04:00';
    const after = '2026-12-30 04:15';
    const both = need('Webcam', 2);
    expect(await find('19:45', '20:00', 5, both)).toContain('Hoa Mai');
    expect(await find(lastSlot, after, 5)).toEqual(['Hoa Lan', 'Hoa Sen', 'Hoa Cúc']);
    expect(await find(lastSlot, after, 5, both)).toBe('NO_EQUIPMENT');
    expect(await find(end, after, 5, both)).toContain('Hoa Mai');
  });

  it('TC-2-54 AC-US26-04 a cancelled meeting gives its devices back', async () => {
    await owner.db.query("UPDATE equipment_bookings SET status = 'RELEASED'");
    expect(await find('09:00', '10:00', 5, need('Webcam', 2))).toHaveLength(3);
  });

  it('TC-2-45 TC-2-46 AC-US07-04 names the first condition that left no room', async () => {
    expect(await find('09:00', '10:00', 5, need('Webcam', 2))).toBe('NO_EQUIPMENT');
    expect(await find('09:00', '10:00', 11, need('Webcam', 5))).toBe('TOO_SMALL');
    expect(await find('22:00', '23:00', 9, need('Webcam', 5))).toBe('BUSY');
  });

  it('TC-2-48 AC-US07-05 a meeting being moved keeps its own devices', async () => {
    const own = { excludeMeetingId: m1, ...need('Webcam', 2) };
    const all = ['Hoa Lan', 'Hoa Sen', 'Hoa Mai', 'Hoa Cúc'];
    expect(await find('09:00', '10:00', 5, own, binh)).toEqual(all);
  });

  it('TC-2-28 AC-US14-02 a movable device under maintenance is not offered', async () => {
    await setDevice('W1', 'MAINTENANCE');
    expect(await find('10:00', '11:00', 5, need('Webcam', 2))).toBe('NO_EQUIPMENT');
    expect(await find('10:00', '11:00', 5, need('Webcam', 1))).toHaveLength(4);
  });

  it('TC-2-32 AC-US14-05 a built-in device under maintenance does not count', async () => {
    await setDevice('MC-CUC', 'MAINTENANCE');
    expect(await find('10:00', '11:00', 5, need('Máy chiếu', 2))).toEqual(['Hoa Lan']);
  });

  it('TC-2-56 AC-US26-03 says what is there and what must be brought', async () => {
    const query = { startAt: at('10:00'), endAt: at('11:00'), attendees: 5 };
    const answer = await ask({ ...query, ...needs(['Máy chiếu', 2], ['Webcam', 1]) }).expect(200);
    const { rooms: found } = answer.body as Found;
    expect(found.map(({ name, builtIn, toBring }) => ({ name, builtIn, toBring }))).toEqual(
      ['Hoa Lan', 'Hoa Cúc'].map((name) => ({
        name,
        builtIn: [{ type: 'Máy chiếu', count: 1 }],
        toBring: [
          { type: 'Máy chiếu', count: 1 },
          { type: 'Webcam', count: 1 },
        ],
      })),
    );
  });

  it('TC-2-84 AC-US26-01 refuses equipment that makes no sense', async () => {
    const query = { startAt: at('10:00'), endAt: at('11:00'), attendees: 5 };
    const webcam = types.Webcam!;
    const refused = [
      webcam,
      'webcam:1',
      `${webcam}:0`,
      `${webcam}:1.5`,
      `${webcam}:-1`,
      `${webcam}:101`,
      `${webcam}:1:1`,
      [`${webcam}:1`, `${webcam}:1`],
      [`${webcam}:1`, `${webcam.toUpperCase()}:1`],
      `${randomUUID()}:1`,
    ];
    for (const equipment of refused) {
      const answer = await ask({ ...query, equipment });
      expect(answer.status, String(equipment)).toBe(400);
      expect(answer.body).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    // Written once or several times, the parameter means the same.
    await ask({ ...query, equipment: `${webcam}:1` }).expect(200);
  });
});
