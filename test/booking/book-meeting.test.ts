import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Meeting } from '../../src/booking/meetings.js';
import { insertSession } from '../../src/identity/sessions.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp, WEB } from '../support/app.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, type Role } from '../support/people.js';
import { addDevice, addRoom, addSharedRooms } from '../support/rooms.js';

interface Person {
  id: string;
  cookie: string;
}
interface Failure {
  code: string;
  details: { fields?: { path: string; reason: string }[]; [key: string]: unknown };
}

const LINK = 'https://meet.google.com/abc-defg-hij';

describe('booking a meeting', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let rooms: Awaited<ReturnType<typeof addSharedRooms>>;
  let an: Person;
  let binh: Person;
  let dung: Person;
  let chi: Person;
  let now: Date;
  /** W1 is held by M1, when the shared meetings are there. */
  let devices: { w1: string; w2: string; p1: string };
  let typeIds: Map<string, string>;

  /** Times are Vietnam time; a time without a day is on D, 29/12/2026. */
  const at = (time: string) =>
    `${time.includes(' ') ? time.replace(' ', 'T') : `2026-12-29T${time}`}:00+07:00`;

  const signIn = async (role: Role, fullName: string): Promise<Person> => {
    const { id, accountId } = await owner.addUser({ roles: [role], fullName, password: false });
    const token = await insertSession(running.app.get(PlatformDatabase), accountId, now);
    return { id, cookie: `session=${token}` };
  };

  const input = (start: string, end: string, more: object = {}) => ({
    requestKey: randomUUID(),
    roomId: rooms.hoaLan.id,
    title: 'Họp nhóm',
    startAt: at(start),
    endAt: at(end),
    expectedAttendees: 5,
    ...more,
  });
  const typeOf = (type: string) => ({ typeId: typeIds.get(type)!, type });
  const need = (type: string, count: number) => ({ typeId: typeIds.get(type)!, count });
  const post = (body: object, person?: Person) =>
    api(running.server)
      .post('/api/v1/meetings')
      .set('Origin', WEB)
      .set('Cookie', person?.cookie ?? '')
      .send(body);
  const book = async (body: object, person = binh) => {
    const response = await post(body, person);
    expect(response.body).toEqual(Meeting.parse(response.body));
    expect(response.status).toBe(201);
    return response.body as Meeting;
  };
  const refused = async (body: object, person = binh) => {
    const response = await post(body, person);
    expect(response.status).toBeGreaterThanOrEqual(400);
    return response.body as Failure;
  };
  /** The fields that were refused, each once. */
  const wrongFields = async (body: object) => {
    const { code, details } = await refused(body);
    expect(code).toBe('VALIDATION_FAILED');
    return [...new Set(details.fields!.map(({ path }) => path))];
  };
  /** How many rows each table has that a booking may write to. */
  const written = async () => {
    const { rows } = await owner.db.query<{ total: number }>(`
      SELECT count(*)::int AS total FROM meetings
      UNION ALL SELECT count(*)::int FROM room_bookings
      UNION ALL SELECT count(*)::int FROM equipment_bookings
      UNION ALL SELECT count(*)::int FROM notifications`);
    return rows.map(({ total }) => total);
  };
  const NOTHING = [0, 0, 0, 0];

  /** M1 (Hoa Mai, 09:00–10:00) by Bình and M2 (Hoa Cúc, 22:00–01:00) by Dũng. */
  const addSharedMeetings = async () => {
    await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaMai.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 6,
      deviceIds: [devices.w1],
    });
    await addMeeting(owner.db, {
      organizerId: dung.id,
      roomId: rooms.hoaCuc.id,
      start: '2026-12-29 22:00',
      end: '2026-12-30 01:00',
      expected: 9,
    });
  };
  /** One-hour meetings in a room of their own, one on each day from the first. */
  const addMany = (organizer: Person, total: number, firstDay: string, cancelled = false) =>
    owner.db.query(
      `INSERT INTO meetings (organizer_id, title, expected_attendees, start_at, end_at,
                             status, cancel_reason_id, cancelled_by, cancelled_at)
       SELECT $1, 'Họp', 2, day, day + interval '1 hour',
              CASE WHEN $4 THEN 'CANCELLED' ELSE 'SCHEDULED' END,
              CASE WHEN $4 THEN (SELECT id FROM cancel_reasons WHERE code = 'OTHER') END,
              CASE WHEN $4 THEN $1::uuid END, CASE WHEN $4 THEN now() END
       FROM generate_series($2::timestamptz, $2::timestamptz + ($3 - 1) * interval '1 day',
                            interval '1 day') AS day`,
      [organizer.id, at(`${firstDay} 08:00`), total, cancelled],
    );

  beforeAll(async () => {
    now = new Date(at('2026-12-28 14:03'));
    running = await startApp({ clock: { now: () => now } });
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
    now = new Date(at('2026-12-28 14:03'));
    await owner.db.query('TRUNCATE rooms, equipment, meetings CASCADE');
    rooms = await addSharedRooms(owner.db);
    devices = {
      w1: await addDevice(owner.db, { type: 'Webcam', code: 'W1' }),
      w2: await addDevice(owner.db, { type: 'Webcam', code: 'W2' }),
      p1: await addDevice(owner.db, { type: 'Máy chiếu', code: 'P1' }),
    };
    const { rows } = await owner.db.query<{ id: string; name: string }>(
      'SELECT id, name FROM equipment_types',
    );
    typeIds = new Map(rows.map(({ id, name }) => [name, id]));
  });

  describe('the link to an online meeting', () => {
    it('TC-3-01 AC-US01-07 keeps the link without the spaces around it', async () => {
      const meeting = await book(input('10:00', '11:00', { meetingUrl: `  ${LINK} ` }));
      expect(meeting.meetingUrl).toBe(LINK);
    });

    it('TC-3-02 AC-US01-07 does not need a link', async () => {
      expect((await book(input('10:00', '11:00'))).meetingUrl).toBeNull();
      expect((await book(input('11:00', '12:00', { meetingUrl: '' }))).meetingUrl).toBeNull();
    });

    it('TC-3-03 AC-US01-07 keeps every character of the link', async () => {
      const links = ['https://zoom.us/j/123?pwd=a%2Fb#x', 'https://hop.cong-ty.test/p/1'];
      const meetings = [
        await book(input('10:00', '11:00', { meetingUrl: links[0] })),
        await book(input('11:00', '12:00', { meetingUrl: links[1] })),
      ];
      expect(meetings.map(({ meetingUrl }) => meetingUrl)).toEqual(links);
    });

    it.each([
      'http://meet.google.com/abc',
      'meet.google.com/abc',
      'javascript:alert(1)',
      'https://',
      'https://a b.test',
      'https://meet.google.com@evil.test/abc',
      'HTTPS://meet.google.com/abc',
      'https://a.test/\u0085',
    ])('TC-3-04 AC-US01-08 refuses %j and books nothing', async (meetingUrl) => {
      expect(await wrongFields(input('10:00', '11:00', { meetingUrl }))).toEqual(['meetingUrl']);
      expect(await written()).toEqual(NOTHING);
    });

    it('TC-3-05 AC-US01-08 takes at most 2,048 characters', async () => {
      const long = (length: number) => 'https://a.test/'.padEnd(length, 'x');
      const meeting = await book(input('10:00', '11:00', { meetingUrl: long(2048) }));
      expect(meeting.meetingUrl).toHaveLength(2048);
      expect(await wrongFields(input('11:00', '12:00', { meetingUrl: long(2049) }))).toEqual([
        'meetingUrl',
      ]);
    });

    it('TC-3-06 AC-US01-08 is checked by the database too', async () => {
      const { id } = await book(input('10:00', '11:00'));
      const save = (url: string) =>
        owner.db.query('UPDATE meetings SET meeting_url = $1 WHERE id = $2', [url, id]);
      await save(LINK);
      for (const url of [
        'http://x.test',
        'https://a b.test',
        'https://a.test/'.padEnd(2049, 'x'),
      ]) {
        await expect(save(url)).rejects.toMatchObject({ constraint: 'meetings_url_check' });
      }
    });
  });

  it('TC-3-13 BR-33 counts people who join online', async () => {
    const body = input('10:00', '11:00', { roomId: rooms.hoaDao.id, meetingUrl: LINK });
    expect(await refused(body)).toMatchObject({
      code: 'CAPACITY_EXCEEDED',
      details: { capacity: 4 },
    });
  });

  it('TC-3-14 AC-US01-01 AC-US08-01 books at once and others see the room taken', async () => {
    const meeting = await book(input('10:00', '11:00', { description: ' Bàn kế hoạch ' }));
    expect(meeting).toEqual({
      id: meeting.id,
      title: 'Họp nhóm',
      description: 'Bàn kế hoạch',
      startAt: '2026-12-29T03:00:00.000Z',
      endAt: '2026-12-29T04:00:00.000Z',
      expectedAttendees: 5,
      state: 'UPCOMING',
      room: { id: rooms.hoaLan.id, name: 'Hoa Lan', location: 'Tầng 2' },
      organizer: { id: binh.id, fullName: 'Bình' },
      equipment: [],
      meetingUrl: null,
      version: 1,
      participants: [],
      myResponse: null,
      checkIn: {
        opensAt: '2026-12-29T02:50:00.000Z',
        deadline: '2026-12-29T03:15:00.000Z',
        checkedInAt: null,
        checkedOutAt: null,
        releasedAt: null,
      },
    });
    const free = await api(running.server)
      .get('/api/v1/rooms/availability')
      .query({ startAt: at('10:00'), endAt: at('11:00'), attendees: 5 })
      .set('Cookie', dung.cookie)
      .expect(200);
    const names = (free.body as { rooms: { name: string }[] }).rooms.map(({ name }) => name);
    expect(names).toEqual(['Hoa Sen', 'Hoa Mai', 'Hoa Cúc']);
  });

  it.each([
    ['10:00', '10:00', 'endAt'],
    ['2026-12-28 13:45', '2026-12-28 15:00', 'startAt'],
    ['2026-12-28 14:10', '2026-12-28 15:00', 'startAt'],
    ['08:00', '16:15', 'endAt'],
    ['2027-03-29 08:00', '2027-03-29 09:00', 'startAt'],
  ])('TC-3-15 AC-US01-02 refuses %s to %s', async (start, end, field) => {
    expect(await wrongFields(input(start, end))).toEqual([field]);
    expect(await written()).toEqual(NOTHING);
  });

  it('TC-3-16 AC-US01-02 takes the quarter going on now and the 90th day', async () => {
    await book(input('2026-12-28 14:00', '2026-12-28 15:00'));
    await book(input('2027-03-28 08:00', '2027-03-28 09:00'));
  });

  it('TC-3-17 AC-US01-03 is for organizers and administrators', async () => {
    const body = input('10:00', '11:00');
    expect((await post(body, chi)).status).toBe(403);
    expect((await post(body)).status).toBe(401);
    expect(await written()).toEqual(NOTHING);
    await book(body, an);
  });

  it('TC-3-18 AC-US01-04 AC-US08-06 needs a number of people that fits the room', async () => {
    const people = (expectedAttendees?: number) => input('10:00', '11:00', { expectedAttendees });
    expect(await wrongFields(people())).toEqual(['expectedAttendees']);
    expect(await wrongFields(people(0))).toEqual(['expectedAttendees']);
    expect(await refused(people(7))).toMatchObject({
      code: 'CAPACITY_EXCEEDED',
      details: { capacity: 6 },
    });
    expect(await written()).toEqual(NOTHING);
    await book(people(6));
  });

  it('TC-3-19 AC-US01-01 checks the title and refuses fields it does not know', async () => {
    const title = (text: string) => input('10:00', '11:00', { title: text });
    expect(await wrongFields(title('   '))).toEqual(['title']);
    expect(await wrongFields(title('ộ'.repeat(201)))).toEqual(['title']);
    expect(await wrongFields(input('10:00', '11:00', { organizerId: dung.id }))).toEqual([
      'organizerId',
    ]);
    expect((await book(title('ộ'.repeat(200)))).title).toHaveLength(200);
  });

  it('TC-3-20 AC-US01-05 lets one person hold two meetings at the same time', async () => {
    await addSharedMeetings();
    await book(input('09:30', '10:30'));
    const { rows } = await owner.db.query('SELECT id FROM meetings WHERE organizer_id = $1', [
      binh.id,
    ]);
    expect(rows).toHaveLength(2);
  });

  it('TC-3-21 AC-US01-06 stops an organizer at 30 coming meetings, but not administrators', async () => {
    await addMany(dung, 30, '2026-12-30');
    await addMany(an, 30, '2026-12-30');
    expect(await refused(input('10:00', '11:00'), dung)).toMatchObject({
      code: 'BOOKING_LIMIT_REACHED',
      details: { limit: 30 },
    });
    await book(input('10:00', '11:00'), an);
  });

  it('TC-3-22 AC-US01-06 counts only coming meetings, also for requests sent together', async () => {
    await addMany(dung, 40, '2026-11-01');
    await addMany(dung, 5, '2026-12-30', true);
    await addMany(dung, 29, '2026-12-30');
    const hours = ['08:00', '09:00', '10:00', '11:00', '12:00'];
    const responses = await Promise.all(
      hours.map((hour) => post(input(hour, hour.replace(':00', ':30')), dung)),
    );
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409, 409, 409, 409]);
  });

  it('TC-3-27 returns the meeting to a repeated request that filled the last place', async () => {
    await addMany(dung, 29, '2026-12-30');
    const body = input('10:00', '11:00');
    const meetings = await Promise.all([book(body, dung), book(body, dung)]);
    expect(meetings[0]).toEqual(meetings[1]);
  });

  it(
    'TC-3-23 AC-US08-02 AC-US07-06 gives a room to one of 50 people',
    { timeout: 60_000 },
    async () => {
      const people: Person[] = [];
      for (let index = 0; index < 50; index++) {
        people.push(await signIn('ORGANIZER', `Người ${index}`));
      }
      for (let round = 0; round < 20; round++) {
        await owner.db.query('TRUNCATE meetings CASCADE');
        const responses = await Promise.all(
          people.map((person) =>
            post(input('14:00', '15:00', { roomId: rooms.hoaMai.id }), person),
          ),
        );
        const failures = responses.filter(({ status }) => status !== 201);
        expect(failures).toHaveLength(49);
        for (const { body } of failures) {
          expect(body).toMatchObject({ code: 'ROOM_UNAVAILABLE', details: { reason: 'BOOKED' } });
        }
        expect(await written()).toEqual([1, 1, 0, 0]);
      }
    },
  );

  it('TC-3-24 AC-US08-03 lets meetings touch but not overlap', async () => {
    await addSharedMeetings();
    const inHoaMai = (start: string, end: string) => input(start, end, { roomId: rooms.hoaMai.id });
    await book(inHoaMai('10:00', '11:00'));
    await book(inHoaMai('08:00', '09:00'));
    expect(await refused(inHoaMai('09:45', '10:15'))).toMatchObject({ code: 'ROOM_UNAVAILABLE' });
  });

  it('TC-3-25 AC-US08-03 knows a meeting that runs past midnight', async () => {
    await addSharedMeetings();
    const inHoaCuc = (start: string, end: string) =>
      input(`2026-12-30 ${start}`, `2026-12-30 ${end}`, { roomId: rooms.hoaCuc.id });
    expect(await refused(inHoaCuc('00:30', '01:30'))).toMatchObject({ code: 'ROOM_UNAVAILABLE' });
    await book(inHoaCuc('01:00', '02:00'));
  });

  it('TC-3-26 AC-US08-04 refuses a closed room and one that does not exist', async () => {
    const closed = { code: 'ROOM_UNAVAILABLE', details: { reason: 'CLOSED' } };
    const inRoom = (roomId: string) => refused(input('10:00', '11:00', { roomId }));
    expect(await inRoom(rooms.phuongVy.id)).toMatchObject(closed);
    expect(await inRoom(rooms.phongCu.id)).toMatchObject(closed);
    expect(await inRoom(randomUUID())).toMatchObject({ code: 'NOT_FOUND' });
    expect(await written()).toEqual(NOTHING);
  });

  /** Runs a change and holds its locks until the booking is waiting for them. */
  const whileBookingWaits = async (
    change: string,
    id: string,
    person: Person,
    body = input('10:00', '11:00'),
  ) => {
    await owner.db.query('BEGIN');
    await owner.db.query(change, [id]);
    const answer = post(body, person).then((response) => response.body as Failure & Meeting);
    try {
      await expect
        .poll(
          async () =>
            (
              await owner.db.query(
                `SELECT pid FROM pg_locks
                 WHERE NOT granted AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`,
              )
            ).rowCount,
          { interval: 5, timeout: 5_000 },
        )
        .toBe(1);
    } finally {
      await owner.db.query('COMMIT');
    }
    return answer;
  };

  it('TC-3-26 AC-US08-04 sees what changed while it was waiting', async () => {
    const leaving = await signIn('ORGANIZER', 'Giang');
    expect(
      await whileBookingWaits(
        `UPDATE users SET status = 'LOCKED' WHERE id = $1`,
        leaving.id,
        leaving,
      ),
    ).toMatchObject({ code: 'COMPANY_UNAVAILABLE', details: { reason: 'PERSON_LOCKED' } });
    const room = rooms.hoaLan.id;
    expect(
      await whileBookingWaits('UPDATE rooms SET capacity = 4 WHERE id = $1', room, binh),
    ).toMatchObject({ code: 'CAPACITY_EXCEEDED', details: { capacity: 4 } });
    expect(
      await whileBookingWaits(`UPDATE rooms SET status = 'MAINTENANCE' WHERE id = $1`, room, binh),
    ).toMatchObject({ code: 'ROOM_UNAVAILABLE', details: { reason: 'CLOSED' } });
    expect(await written()).toEqual(NOTHING);
  });

  it('TC-3-27 AC-US08-05 accepts an uppercase room ID and a lowercase retry', async () => {
    const body = input('10:00', '11:00');
    const first = await post({ ...body, roomId: body.roomId.toUpperCase() }, binh).expect(201);
    expect(await book(body)).toEqual(Meeting.parse(first.body));
  });

  it('TC-3-27 AC-US08-05 makes one meeting however often a request is sent', async () => {
    const twice = input('10:00', '11:00');
    expect(await book(twice)).toEqual(await book(twice));
    const often = input('11:00', '12:00');
    const meetings = await Promise.all(Array.from({ length: 10 }, () => book(often)));
    expect(new Set(meetings.map(({ id }) => id)).size).toBe(1);
    expect(await written()).toEqual([2, 2, 0, 0]);
  });

  it('TC-3-28 AC-US08-05 answers a repeated request after its time has passed', async () => {
    const body = input('2026-12-28 14:00', '2026-12-28 15:00');
    now = new Date(at('2026-12-28 14:14'));
    const { id } = await book(body);
    now = new Date(at('2026-12-28 14:16'));
    expect((await book(body)).id).toBe(id);
  });

  it('TC-3-29 AC-US08-05 AC-US08-07 ties the key to one request of one person', async () => {
    const body = input('10:00', '11:00');
    const { id } = await book(body);
    expect(await refused({ ...body, title: 'Tên khác' })).toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      details: { meetingId: id },
    });
    const other = await book({ ...body, roomId: rooms.hoaSen.id }, dung);
    expect(other.id).not.toBe(id);

    await owner.db.query(
      `UPDATE meetings SET status = 'CANCELLED', cancelled_by = organizer_id, cancelled_at = now(),
         cancel_reason_id = (SELECT id FROM cancel_reasons WHERE code = 'OTHER') WHERE id = $1`,
      [id],
    );
    expect(await book(body)).toMatchObject({ id, state: 'CANCELLED' });
  });

  it('BR-02 BR-24 takes both limits from the configuration', async () => {
    const strict = await startApp({
      clock: { now: () => now },
      env: { BOOKING_DAYS_AHEAD: '1', BOOKING_MAX_UPCOMING: '1' },
    });
    const people = await connectOwner(strict.database.url('meetdibs_owner'));
    try {
      const { accountId } = await people.addUser({ roles: ['ORGANIZER'], password: false });
      const { hoaLan } = await addSharedRooms(people.db);
      const token = await insertSession(strict.app.get(PlatformDatabase), accountId, now);
      const send = (start: string, end: string) =>
        api(strict.server)
          .post('/api/v1/meetings')
          .set('Origin', WEB)
          .set('Cookie', `session=${token}`)
          .send(input(start, end, { roomId: hoaLan.id }));
      expect((await send('2026-12-30 08:00', '2026-12-30 09:00')).body).toMatchObject({
        details: { fields: [{ path: 'startAt', reason: 'TOO_FAR' }] },
      });
      expect((await send('10:00', '11:00')).status).toBe(201);
      expect((await send('11:00', '12:00')).body).toMatchObject({ details: { limit: 1 } });
    } finally {
      await people.db.end();
      await strict.stop();
    }
  });

  it.each(['meetings', 'room_bookings', 'equipment_bookings'])(
    'TC-3-30 TR-02 leaves nothing behind when it fails after writing %s',
    async (table) => {
      await owner.db.query(`
        CREATE FUNCTION break_down() RETURNS trigger LANGUAGE plpgsql AS
          $$ BEGIN RAISE EXCEPTION 'broken on purpose'; END $$;
        CREATE TRIGGER break_down AFTER INSERT ON ${table} EXECUTE FUNCTION break_down()`);
      const body = input('10:00', '11:00', {
        equipment: [need('Webcam', 1), need('Máy chiếu', 1)],
      });
      try {
        expect(await refused(body)).toMatchObject({ code: 'INTERNAL_ERROR' });
      } finally {
        await owner.db.query('DROP FUNCTION break_down CASCADE');
      }
      expect(await written()).toEqual(NOTHING);
      await book(body);
    },
  );

  describe('with equipment', { timeout: 60_000 }, () => {
    const ROUNDS = 20;
    const codes = ({ equipment }: Meeting) => equipment.map(({ assetCode }) => assetCode);
    const outcomes = (answers: { body: unknown }[]) =>
      answers.map(({ body }) => (body as Failure).code ?? 'BOOKED').sort();
    const eachRound = async (check: () => Promise<void>) => {
      for (let round = 0; round < ROUNDS; round++) {
        await owner.db.query('TRUNCATE meetings CASCADE');
        await check();
      }
    };

    it('TC-3-31 AC-US12-01 holds the room and the devices together', async () => {
      const body = input('11:00', '12:00', {
        equipment: [need('Webcam', 2), need('Máy chiếu', 1)],
      });
      const meeting = await book(body);
      expect(meeting.equipment).toEqual([
        { ...typeOf('Máy chiếu'), assetCode: 'P1', name: 'P1' },
        { ...typeOf('Webcam'), assetCode: 'W1', name: 'W1' },
        { ...typeOf('Webcam'), assetCode: 'W2', name: 'W2' },
      ]);
      expect(await written()).toEqual([1, 1, 3, 0]);
      expect(await book(body)).toEqual(meeting);
      for (const type of ['Webcam', 'Máy chiếu']) {
        expect(
          await refused(
            input('11:45', '12:45', { roomId: rooms.hoaSen.id, equipment: [need(type, 1)] }),
          ),
        ).toMatchObject({ code: 'EQUIPMENT_UNAVAILABLE', details: { missing: [{ free: 0 }] } });
      }
      const free = await api(running.server)
        .get('/api/v1/rooms/availability')
        .query({
          startAt: at('11:00'),
          endAt: at('12:00'),
          attendees: 5,
          equipment: `${typeIds.get('Webcam')}:1`,
        })
        .set('Cookie', dung.cookie);
      expect(free.body).toEqual({ rooms: [], noneBecause: 'NO_EQUIPMENT' });

      await owner.db.query(`UPDATE equipment_bookings SET status = 'RELEASED'`);
      expect((await book(body)).equipment).toEqual([]);
    });

    it('TC-3-32 AC-US12-02 names every type that is missing and holds nothing', async () => {
      await addSharedMeetings();
      const before = await written();
      const equipment = [need('Webcam', 2), need('Máy chiếu', 2)];
      expect(await refused(input('09:00', '10:00', { equipment }))).toMatchObject({
        code: 'EQUIPMENT_UNAVAILABLE',
        details: {
          missing: [
            { ...typeOf('Webcam'), asked: 2, free: 1 },
            { ...typeOf('Máy chiếu'), asked: 2, free: 1 },
          ],
        },
      });
      expect(await written()).toEqual(before);
      await book(input('09:00', '10:00'));
    });

    it('TC-3-33 AC-US12-03 gives the last two devices to one of two people', async () => {
      await owner.db.query(`UPDATE equipment SET status = 'MAINTENANCE' WHERE id = $1`, [
        devices.w2,
      ]);
      const both = [need('Webcam', 1), need('Máy chiếu', 1)];
      await eachRound(async () => {
        const answers = await Promise.all([
          post(input('14:00', '15:00', { equipment: both }), binh),
          post(
            input('14:00', '15:00', { roomId: rooms.hoaSen.id, equipment: both.toReversed() }),
            dung,
          ),
        ]);
        expect(outcomes(answers)).toEqual(['BOOKED', 'EQUIPMENT_UNAVAILABLE']);
        expect(await written()).toEqual([1, 1, 2, 0]);
      });
    });

    it('TC-3-34 AC-US12-04 brings a movable device, never one fixed in a room', async () => {
      const inHoaLan = input('10:00', '11:00', { equipment: [need('Máy chiếu', 1)] });
      expect(codes(await book(inHoaLan))).toEqual(['P1']);
      const inHoaDao = input('11:00', '12:00', {
        roomId: rooms.hoaDao.id,
        expectedAttendees: 4,
        equipment: [need('Máy chiếu', 2)],
      });
      expect(await refused(inHoaDao)).toMatchObject({ details: { missing: [{ free: 1 }] } });
    });

    it('TC-3-35 AC-US12-05 gives two people a webcam each', async () => {
      const equipment = [need('Webcam', 1)];
      await eachRound(async () => {
        const meetings = await Promise.all([
          book(input('14:00', '15:00', { equipment }), binh),
          book(input('14:00', '15:00', { roomId: rooms.hoaSen.id, equipment }), dung),
        ]);
        expect(meetings.flatMap(codes).sort()).toEqual(['W1', 'W2']);
      });
    });

    it('TC-3-36 AC-US12-05 turns nobody away while there is a webcam for each', async () => {
      const people: { person: Person; roomId: string }[] = [];
      for (let index = 0; index < 10; index++) {
        const person = await signIn('ORGANIZER', `Người xin webcam ${index}`);
        const { id } = await addRoom(owner.db, { name: `Phòng ${index}`, capacity: 8 });
        people.push({ person, roomId: id });
        if (index >= 2) await addDevice(owner.db, { type: 'Webcam', code: `W${index + 1}` });
      }
      const equipment = [need('Webcam', 1)];
      await eachRound(async () => {
        const meetings = await Promise.all(
          people.map(({ person, roomId }) =>
            book(input('14:00', '15:00', { roomId, equipment }), person),
          ),
        );
        expect(new Set(meetings.flatMap(codes)).size).toBe(10);
      });
    });

    it('TC-3-37 AC-US12-02 never takes a webcam that has gone to maintenance', async () => {
      const body = () => input('09:00', '10:00', { equipment: [need('Webcam', 1)] });
      const maintenance = `UPDATE equipment SET status = 'MAINTENANCE' WHERE id = $1`;
      await eachRound(async () => {
        await owner.db.query(`UPDATE equipment SET status = 'ACTIVE'`);
        await addSharedMeetings();
        const [answer, change] = await Promise.all([
          post(body(), dung),
          api(running.server)
            .put(`/api/v1/equipment/${devices.w2}/status`)
            .set('Origin', WEB)
            .set('Cookie', an.cookie)
            .send({ status: 'MAINTENANCE' }),
        ]);
        expect(change.status).toBe(200);
        const [outcome] = outcomes([answer]);
        expect(['BOOKED', 'EQUIPMENT_UNAVAILABLE']).toContain(outcome);
        // Booked just before it broke: then Dũng is told.
        expect(await written()).toEqual(outcome === 'BOOKED' ? [3, 3, 2, 1] : [2, 2, 1, 0]);
      });

      await owner.db.query(`TRUNCATE meetings CASCADE`);
      await owner.db.query(`UPDATE equipment SET status = 'ACTIVE'`);
      await addSharedMeetings();
      expect(await whileBookingWaits(maintenance, devices.w2, dung, body())).toMatchObject({
        code: 'EQUIPMENT_UNAVAILABLE',
        details: { missing: [{ free: 0 }] },
      });

      // Another one is free, so nobody is told that there is none.
      await owner.db.query(`UPDATE equipment SET status = 'ACTIVE'`);
      await addDevice(owner.db, { type: 'Webcam', code: 'W3' });
      expect(codes(await whileBookingWaits(maintenance, devices.w2, dung, body()))).toEqual(['W3']);
    });

    it('TC-3-38 AC-US12-02 refuses a wrong list of equipment', async () => {
      const wrong = (equipment: unknown) => wrongFields(input('10:00', '11:00', { equipment }));
      expect(await wrong([need('Webcam', 0)])).toEqual(['equipment.0.count']);
      expect(await wrong([need('Webcam', 101)])).toEqual(['equipment.0.count']);
      expect(await wrong([need('Webcam', 1), need('Webcam', 1)])).toEqual(['equipment']);
      expect(await wrong([{ typeId: randomUUID(), count: 1 }])).toEqual(['equipment']);
      const many = Array.from({ length: 21 }, () => ({ typeId: randomUUID(), count: 1 }));
      expect(await wrong(many)).toEqual(['equipment']);
      expect(await written()).toEqual(NOTHING);
    });

    it('AC-US08-02 says that the room is taken before looking at the equipment', async () => {
      await book(input('10:00', '11:00'));
      expect(
        await refused(input('10:00', '11:00', { equipment: [need('Webcam', 3)] }), dung),
      ).toMatchObject({ code: 'ROOM_UNAVAILABLE' });
    });
  });
});
