import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startApp, WEB } from '../support/app.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';
import { addRoom, addSharedRooms } from '../support/rooms.js';

interface Found {
  rooms: { id: string; name: string; status: string }[];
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
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    await owner.db.query('TRUNCATE rooms, equipment, meetings CASCADE');
    rooms = await addSharedRooms(owner.db);
    m1 = await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaMai.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 6,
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
    expect((answer.body as Found).rooms[0]).toEqual(page.body);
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
});
