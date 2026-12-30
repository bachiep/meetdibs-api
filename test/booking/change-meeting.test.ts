import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Meeting } from '../../src/booking/meetings.js';
import { expectInvariants } from '../support/invariants.js';
import {
  addM1,
  at,
  audited,
  everything,
  iso,
  startMeetingApp,
  told,
  whileBroken,
  type MeetingApp,
  type Person,
} from '../support/meeting-app.js';
import { addMeeting } from '../support/meetings.js';

const ROUNDS = 20;

describe('US-02 changing a meeting', { timeout: 60_000 }, () => {
  let app: MeetingApp;
  let shared: Awaited<ReturnType<typeof addM1>>;
  let an: Person;
  let binh: Person;
  let chi: Person;
  let dung: Person;

  const read = async (person = binh, id = shared.m1) =>
    (await app.ok('get', `meetings/${id}`, person)) as Meeting;
  const change = async (body: object, person = binh) =>
    (await app.ok('patch', `meetings/${shared.m1}`, person, {
      version: (await read(an)).version,
      ...body,
    })) as Meeting;
  const refused = async (body: object, person = binh, id = shared.m1) =>
    app.refused('patch', `meetings/${id}`, person, { version: (await read(an)).version, ...body });
  const time = (start: string, end: string) => ({ startAt: at(start), endAt: at(end) });
  const codes = ({ equipment }: Meeting) => equipment.map(({ assetCode }) => assetCode);
  const busy = async (roomId: string, date = '2026-12-29') => {
    const { rooms } = (await app.ok('get', `rooms/schedule?date=${date}`, an)) as {
      rooms: { id: string; busy: { startAt: string; endAt: string }[] }[];
    };
    return rooms.find(({ id }) => id === roomId)!.busy.map(({ startAt }) => startAt);
  };
  const take = (roomId: string, start: string, end: string, deviceIds: string[] = []) =>
    addMeeting(app.owner.db, {
      organizerId: dung.id,
      roomId,
      start: `2026-12-29 ${start}`,
      end: `2026-12-29 ${end}`,
      expected: 2,
      deviceIds,
    });
  /** The request is refused with this code and not one row changes. */
  const leavesAll = async (body: object, code: string, person = binh) => {
    const before = await everything(app.owner.db);
    const failure = await refused(body, person);
    expect(failure.code).toBe(code);
    expect(await everything(app.owner.db)).toEqual(before);
    return failure;
  };

  beforeAll(async () => {
    app = await startMeetingApp();
    ({ an, binh, chi, dung } = app.people);
  });
  afterAll(() => app.stop());
  beforeEach(async () => {
    app.setNow('2026-12-28 14:03');
    shared = await addM1(app);
  });
  afterEach(() => expectInvariants(app.owner.db));

  it('TC-4-01 AC-US02-01 moves the room and the devices, and asks for an answer again', async () => {
    const moved = await change(time('11:00', '12:00'));
    expect(moved).toMatchObject({ startAt: iso('11:00'), endAt: iso('12:00'), version: 2 });
    expect(codes(moved)).toEqual(['W1']);
    expect(await busy(shared.rooms.hoaMai.id)).toEqual([iso('11:00')]);
    expect((await read(chi)).myResponse).toBe('PENDING');
    expect((await read(dung)).myResponse).toBe('DECLINED');
    expect(await told(app.owner.db)).toEqual([
      {
        who: 'Chi',
        type: 'MEETING_MOVED',
        payload: {
          version: 2,
          from: { startAt: iso('09:00'), endAt: iso('10:00') },
          to: { startAt: iso('11:00'), endAt: iso('12:00') },
        },
      },
    ]);
  });

  it('TC-4-02 AC-US02-02 keeps the old hour when the room is taken at the new one', async () => {
    await take(shared.rooms.hoaMai.id, '11:00', '12:00');
    const { details } = await leavesAll(time('11:00', '12:00'), 'ROOM_UNAVAILABLE');
    expect(details.reason).toBe('BOOKED');
  });

  it('TC-4-03 AC-US02-02 keeps the old hour when there is no device left at the new one', async () => {
    await take(shared.rooms.hoaSen.id, '11:00', '12:00', [shared.devices.w1, shared.devices.w2]);
    const { details } = await leavesAll(time('11:00', '12:00'), 'EQUIPMENT_UNAVAILABLE');
    expect(details.missing).toMatchObject([{ type: 'Webcam', asked: 1, free: 0 }]);
  });

  it('takes another webcam when its own is taken at the new hour', async () => {
    await take(shared.rooms.hoaSen.id, '11:00', '12:00', [shared.devices.w1]);
    expect(codes(await change(time('11:00', '12:00')))).toEqual(['W2']);
  });

  it('TC-4-04 AC-US02-01 may overlap its own old hour', async () => {
    const moved = await change(time('09:15', '10:15'));
    expect(moved).toMatchObject({ startAt: iso('09:15') });
    expect(codes(moved)).toEqual(['W1']);
  });

  it('TC-4-05 AC-US02-01 moves hour and room at once, also when the old room is taken then', async () => {
    await take(shared.rooms.hoaMai.id, '11:00', '12:00');
    const moved = await change({ ...time('11:00', '12:00'), roomId: shared.rooms.hoaCuc.id });
    expect(moved).toMatchObject({ startAt: iso('11:00'), room: { name: 'Hoa Cúc' } });
  });

  it('TC-4-06 AC-US02-03 never writes over the change of someone else', async () => {
    await app.ok('patch', `meetings/${shared.m1}`, an, { version: 1, title: 'Của An' });
    const old = { version: 1, ...time('11:00', '12:00') };
    expect(await leavesAll(old, 'MEETING_CHANGED')).toMatchObject({ status: 409 });
    expect(await read()).toMatchObject({ title: 'Của An', startAt: iso('09:00') });

    for (let round = 0; round < ROUNDS; round++) {
      const { version } = await read();
      const answers = await Promise.all([
        app.send('patch', `meetings/${shared.m1}`, an, { version, title: `Lần ${round}` }),
        app.send('patch', `meetings/${shared.m1}`, binh, { version, description: `Lần ${round}` }),
      ]);
      expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    }
  });

  describe('TC-4-07 AC-US02-04 once it has started or is checked in', () => {
    const everyMove = () => [
      time('11:00', '12:00'),
      { roomId: shared.rooms.hoaCuc.id },
      { expectedAttendees: 5 },
      { equipment: [] },
    ];

    it('still moves a minute before', async () => {
      app.setNow('08:59');
      for (const body of everyMove()) await change(body);
    });
    it('no longer moves at the start', async () => {
      app.setNow('09:00');
      for (const body of everyMove()) await leavesAll(body, 'INVALID_STATE');
    });
    it('no longer moves after check-in', async () => {
      shared = await addM1(app, { status: 'CHECKED_IN' });
      app.setNow('08:56');
      for (const body of everyMove()) await leavesAll(body, 'INVALID_STATE');
    });
  });

  it('TC-4-08 AC-US02-06 AC-US02-10 changes the text until the end and tells nobody', async () => {
    const text = (link: string) => ({ title: 'Mới', description: 'Mang máy', meetingUrl: link });
    app.setNow('08:00');
    expect(await change(text('https://meet.google.com/a'))).toMatchObject(
      text('https://meet.google.com/a'),
    );
    app.setNow('09:05');
    await change({ title: 'Mới hơn', meetingUrl: 'https://meet.google.com/b' });
    expect(await read(chi)).toMatchObject({
      title: 'Mới hơn',
      description: 'Mang máy',
      meetingUrl: 'https://meet.google.com/b',
      myResponse: 'ACCEPTED',
    });
    expect(await told(app.owner.db)).toEqual([]);
    app.setNow('10:00');
    await leavesAll({ title: 'Muộn' }, 'INVALID_STATE');
  });

  it('TC-3-10 TC-3-11 AC-US02-10 changes and removes the link, also while it goes on', async () => {
    const link = 'https://meet.google.com/abc-defg-hij';
    expect(await change({ meetingUrl: link })).toMatchObject({ meetingUrl: link });
    app.setNow('09:30');
    await change({ meetingUrl: '' });
    expect(await read(chi)).toMatchObject({ meetingUrl: null, myResponse: 'ACCEPTED' });
    await leavesAll({ meetingUrl: 'http://meet.google.com/a' }, 'VALIDATION_FAILED');
    app.setNow('10:00');
    await leavesAll({ meetingUrl: link }, 'INVALID_STATE');
    expect(await told(app.owner.db)).toEqual([]);
  });

  it('TC-4-09 AC-US02-07 changes the room and keeps the answers', async () => {
    const moved = await change({ roomId: shared.rooms.hoaCuc.id });
    expect(codes(moved)).toEqual(['W1']);
    expect((await read(chi)).myResponse).toBe('ACCEPTED');
    expect(await told(app.owner.db)).toEqual([
      {
        who: 'Chi',
        type: 'MEETING_MOVED',
        payload: { version: 2, from: { room: 'Hoa Mai' }, to: { room: 'Hoa Cúc' } },
      },
    ]);
  });

  it('TC-4-10 AC-US12-06 adds, drops and takes back devices', async () => {
    const { need } = shared;
    const both = await change({ equipment: [need('Webcam'), need('Máy chiếu')] });
    expect(codes(both)).toEqual(['P1', 'W1']);
    expect(codes(await change({ equipment: [need('Máy chiếu')] }))).toEqual(['P1']);
    expect(codes(await change({ equipment: [need('Webcam'), need('Máy chiếu')] }))).toHaveLength(2);
    expect(await read(chi)).toMatchObject({ room: { name: 'Hoa Mai' }, myResponse: 'ACCEPTED' });
    expect(await told(app.owner.db)).toEqual([]);
  });

  it('keeps its own webcam, not the first one on the list', async () => {
    shared = await addM1(app, { deviceIds: [] });
    await app.owner.db.query(
      `INSERT INTO equipment_bookings (meeting_id, equipment_id, start_at, end_at)
       SELECT id, $2, start_at, end_at FROM meetings WHERE id = $1`,
      [shared.m1, shared.devices.w2],
    );
    const { need } = shared;
    const more = await change({ equipment: [need('Webcam'), need('Máy chiếu')] });
    expect(codes(more)).toEqual(['P1', 'W2']);
    expect(codes(await change(time('09:30', '10:30')))).toEqual(['P1', 'W2']);
  });

  it('TC-4-11 AC-US02-01 fits the people into the room', async () => {
    const { hoaDao, hoaLan, hoaMai } = shared.rooms;
    const small = await leavesAll({ roomId: hoaDao.id }, 'CAPACITY_EXCEEDED');
    expect(small.details).toEqual({ capacity: 4 });
    await change({ roomId: hoaLan.id });
    await change({ roomId: hoaMai.id });
    const many = await leavesAll({ expectedAttendees: 9 }, 'CAPACITY_EXCEEDED');
    expect(many.details).toEqual({ capacity: 8 });
  });

  it('BR-06 BR-22 counts the people invited when they are more than planned', async () => {
    const guests = [];
    for (const name of ['Em', 'Giang', 'Hà', 'Khoa']) {
      guests.push({ id: (await app.signIn('PARTICIPANT', name)).id, response: 'PENDING' });
    }
    guests.push({ id: dung.id, response: 'DECLINED' });
    shared = await addM1(app, { expected: 2, guests });
    // Bình and four guests: five people, while Dũng declined.
    await leavesAll({ roomId: shared.rooms.hoaDao.id }, 'CAPACITY_EXCEEDED');
    await change({ roomId: shared.rooms.hoaLan.id });
  });

  it('TC-4-12 AC-US02-01 looks at the room only when hour or room change', async () => {
    const { hoaMai, hoaCuc } = shared.rooms;
    await app.owner.db.query(`UPDATE rooms SET status = 'MAINTENANCE' WHERE id = $1`, [hoaMai.id]);
    await change({ title: 'Vẫn sửa được' });
    const closed = await leavesAll(time('11:00', '12:00'), 'ROOM_UNAVAILABLE');
    expect(closed.details.reason).toBe('CLOSED');
    await change({ ...time('11:00', '12:00'), roomId: hoaCuc.id });
  });

  it.each([
    ['2026-12-28 13:00', '2026-12-28 14:00', 'startAt'],
    ['09:10', '10:00', 'startAt'],
    ['09:00', '17:15', 'endAt'],
    ['2027-03-29 09:00', '2027-03-29 10:00', 'startAt'],
  ])('TC-4-13 AC-US02-01 refuses %s to %s', async (start, end, path) => {
    const { details } = await leavesAll(time(start, end), 'VALIDATION_FAILED');
    expect(details.fields!.map((field) => field.path)).toEqual([path]);
  });

  it('TC-4-14 AC-US02-05 is for the organizer and administrators', async () => {
    const stranger = await app.signIn('ORGANIZER', 'Lan');
    const body = { title: 'Của người khác' };
    expect((await leavesAll(body, 'NOT_FOUND', stranger)).status).toBe(404);
    expect((await leavesAll(body, 'FORBIDDEN', chi)).status).toBe(403);
    expect((await leavesAll(body, 'FORBIDDEN', dung)).status).toBe(403);
    expect(await refused(body, dung, randomUUID())).toMatchObject({ status: 404 });
  });

  it('TC-4-15 AC-US02-08 tells the organizer what an administrator changed', async () => {
    await change({ ...time('11:00', '12:00'), title: 'Dời' }, an);
    expect(await told(app.owner.db)).toEqual([
      {
        who: 'Bình',
        type: 'MEETING_CHANGED_BY_ADMIN',
        payload: {
          version: 2,
          actorId: an.id,
          fields: ['title', 'startAt', 'endAt'],
          from: { startAt: iso('09:00'), endAt: iso('10:00') },
          to: { startAt: iso('11:00'), endAt: iso('12:00') },
        },
      },
      expect.objectContaining({ who: 'Chi', type: 'MEETING_MOVED' }),
    ]);
    const entry = {
      actor_id: an.id,
      action: 'MEETING_CHANGED',
      target_id: shared.m1,
      details: { fields: ['title', 'startAt', 'endAt'] },
    };
    expect(await audited(app.owner.db)).toEqual([entry]);

    await change(time('13:00', '14:00'));
    expect(await audited(app.owner.db)).toEqual([entry]);
    expect((await told(app.owner.db)).filter(({ who }) => who === 'Bình')).toHaveLength(1);
  });

  it('changes nothing when every value is the one it has', async () => {
    const { title, startAt, endAt, room, expectedAttendees } = await read();
    const before = await everything(app.owner.db);
    const same = { title, startAt, endAt, roomId: room.id, expectedAttendees };
    expect(await change({ ...same, equipment: [shared.need('Webcam')] }, an)).toMatchObject({
      version: 1,
    });
    expect(await everything(app.owner.db)).toEqual(before);
  });

  it.each([
    ['UPDATE', 'meetings'],
    ['UPDATE', 'room_bookings'],
    ['UPDATE', 'equipment_bookings'],
    ['INSERT', 'equipment_bookings'],
    ['UPDATE', 'meeting_participants'],
    ['INSERT', 'notifications'],
    ['INSERT', 'audit_logs'],
  ])('TC-4-16 TR-02 leaves all as it was when it fails after %s of %s', async (event, table) => {
    const body = {
      ...time('11:00', '12:00'),
      roomId: shared.rooms.hoaCuc.id,
      equipment: [shared.need('Webcam'), shared.need('Máy chiếu')],
    };
    await whileBroken(app.owner.db, event, table, async () => {
      await leavesAll(body, 'INTERNAL_ERROR', an);
    });
    await change(body, an);
  });

  it('TC-4-16 AC-US02-02 two meetings that swap rooms never wait for each other forever', async () => {
    for (let round = 0; round < ROUNDS; round++) {
      shared = await addM1(app);
      const { rooms, m1 } = shared;
      const m2 = await take(rooms.hoaCuc.id, '09:00', '10:00');
      const answers = await Promise.all([
        app.send('patch', `meetings/${m1}`, binh, { version: 1, roomId: rooms.hoaCuc.id }),
        app.send('patch', `meetings/${m2}`, dung, { version: 1, roomId: rooms.hoaMai.id }),
      ]);
      expect(answers.map(({ body }) => (body as { code?: string }).code)).toEqual([
        'ROOM_UNAVAILABLE',
        'ROOM_UNAVAILABLE',
      ]);
    }
  });
});
