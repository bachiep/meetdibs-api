import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Meeting, MeetingList } from '../../src/booking/meetings.js';
import { RoomSchedule } from '../../src/booking/room-schedule.js';
import { insertSession } from '../../src/identity/sessions.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp, WEB } from '../support/app.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, type Role } from '../support/people.js';
import { addDevice, addSharedRooms } from '../support/rooms.js';

interface Person {
  id: string;
  cookie: string;
}

const LINK = 'https://meet.google.com/abc-defg-hij';

describe('KT-12 looking at meetings', () => {
  const now = new Date('2026-12-28T14:03:00+07:00');
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let rooms: Awaited<ReturnType<typeof addSharedRooms>>;
  let an: Person;
  let binh: Person;
  let dung: Person;
  let chi: Person;
  let m1: string;
  let m2: string;

  const signIn = async (role: Role, fullName: string): Promise<Person> => {
    const { id, accountId } = await owner.addUser({ roles: [role], fullName, password: false });
    const token = await insertSession(running.app.get(PlatformDatabase), accountId, now);
    return { id, cookie: `session=${token}` };
  };
  const get = (path: string, person: Person) =>
    api(running.server).get(`/api/v1/${path}`).set('Cookie', person.cookie);
  const open = async (id: string, person: Person) => {
    const response = await get(`meetings/${id}`, person).expect(200);
    expect(response.body).toEqual(Meeting.parse(response.body));
    return response.body as Meeting;
  };
  const list = async (from: string, to: string, person: Person) => {
    const response = await get(`meetings?from=${from}&to=${to}`, person).expect(200);
    expect(response.body).toEqual(MeetingList.parse(response.body));
    return (response.body as MeetingList).items;
  };
  const titles = async (from: string, to: string, person: Person) =>
    (await list(from, to, person)).map(({ title }) => title);
  const schedule = async (date: string, person: Person) => {
    const response = await get(`rooms/schedule?date=${date}`, person).expect(200);
    expect(response.body).toEqual(RoomSchedule.parse(response.body));
    return new Map((response.body as RoomSchedule).rooms.map((room) => [room.name, room]));
  };
  const refusedFields = async (path: string) => {
    const { body } = (await get(path, binh).expect(400)) as {
      body: { code: string; details: { fields: { path: string }[] } };
    };
    expect(body.code).toBe('VALIDATION_FAILED');
    return body.details.fields.map((field) => field.path);
  };
  const vietnam = (time: string) => new Date(`${time.replace(' ', 'T')}:00+07:00`).toISOString();

  beforeAll(async () => {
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
    await owner.db.query('TRUNCATE rooms, equipment, meetings CASCADE');
    rooms = await addSharedRooms(owner.db);
    const w1 = await addDevice(owner.db, { type: 'Webcam', code: 'W1' });
    m1 = await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaMai.id,
      title: 'M1',
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 6,
      url: LINK,
      deviceIds: [w1],
      guests: [{ id: chi.id, response: 'DECLINED' }],
    });
    m2 = await addMeeting(owner.db, {
      organizerId: dung.id,
      roomId: rooms.hoaCuc.id,
      title: 'M2',
      start: '2026-12-29 22:00',
      end: '2026-12-30 01:00',
      expected: 9,
    });
    await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaSen.id,
      title: 'M3',
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 5,
      status: 'CANCELLED',
    });
  });

  describe('one meeting', () => {
    it('TC-3-07 AC-US01-09 shows the link to everyone in the meeting and to administrators', async () => {
      for (const person of [binh, chi, an]) expect((await open(m1, person)).meetingUrl).toBe(LINK);
      expect(await open(m1, chi)).toMatchObject({
        title: 'M1',
        state: 'UPCOMING',
        room: { name: 'Hoa Mai' },
        organizer: { fullName: 'Bình' },
        equipment: [{ type: 'Webcam', assetCode: 'W1' }],
        myResponse: 'DECLINED',
      });
    });

    it('TC-3-08 AC-US01-09 gives nobody else the link, or a sign that there is one', async () => {
      const time = 'startAt=2026-12-29T09:00:00%2B07:00&endAt=2026-12-29T10:00:00%2B07:00';
      const answers = [
        await get(`meetings/${m1}`, dung).expect(404),
        await get('rooms/schedule?date=2026-12-29', dung).expect(200),
        await get(`rooms/availability?${time}&attendees=5`, dung).expect(200),
      ];
      for (const { text } of answers) expect(text).not.toMatch(/meet\.google|url|link/i);
    });

    it('TC-3-42 AC-US01-09 answers the same for a meeting of others and for none at all', async () => {
      const [others, none] = await Promise.all(
        [m1, randomUUID()].map((id) => get(`meetings/${id}`, dung).expect(404)),
      );
      const withoutRequestId = ({ body }: { body: object }) => ({ ...body, requestId: '' });
      expect(withoutRequestId(others!)).toEqual(withoutRequestId(none!));
    });

    it('TC-3-12 BR-33 keeps the link out of the log and the audit trail', async () => {
      const created = await api(running.server)
        .post('/api/v1/meetings')
        .set('Origin', WEB)
        .set('Cookie', binh.cookie)
        .send({
          requestKey: randomUUID(),
          roomId: rooms.hoaLan.id,
          title: 'Có link',
          startAt: vietnam('2026-12-29 14:00'),
          endAt: vietnam('2026-12-29 15:00'),
          expectedAttendees: 5,
          meetingUrl: LINK,
        })
        .expect(201);
      await open((created.body as Meeting).id, binh);
      expect(running.logger.lines.join('\n')).toContain('/api/v1/meetings');
      const { rows } = await owner.db.query('SELECT details FROM audit_logs');
      expect(running.logger.lines.join('\n') + JSON.stringify(rows)).not.toContain('meet.google');
    });
  });

  describe('my calendar', () => {
    it('TC-3-44 AC-KT12-01 lists the meetings I hold or am invited to, with their state', async () => {
      const mine = await list('2026-12-28', '2027-01-03', binh);
      expect(mine.map(({ title, state }) => [title, state]).sort()).toEqual([
        ['M1', 'UPCOMING'],
        ['M3', 'CANCELLED'],
      ]);
      expect(await list('2026-12-28', '2027-01-03', chi)).toMatchObject([
        { title: 'M1', myResponse: 'DECLINED' },
      ]);
      expect(await titles('2026-12-28', '2027-01-03', dung)).toEqual(['M2']);
      expect(await titles('2026-12-28', '2027-01-03', an)).toEqual([]);
    });

    it('lists the earliest meeting first', async () => {
      await addMeeting(owner.db, {
        organizerId: dung.id,
        roomId: rooms.hoaDao.id,
        title: 'Sớm hơn',
        start: '2026-12-29 07:00',
        end: '2026-12-29 08:00',
        expected: 2,
      });
      expect(await titles('2026-12-29', '2026-12-29', dung)).toEqual(['Sớm hơn', 'M2']);
    });

    it('TC-3-45 AC-KT12-04 shows a meeting on both days when it crosses midnight', async () => {
      expect(await titles('2026-12-29', '2026-12-29', dung)).toEqual(['M2']);
      expect(await titles('2026-12-30', '2026-12-30', dung)).toEqual(['M2']);
      expect(await titles('2026-12-31', '2026-12-31', dung)).toEqual([]);
      expect(await titles('2026-12-28', '2026-12-28', dung)).toEqual([]);
    });

    it('TC-3-45 AC-KT12-04 leaves a meeting that ends at midnight on its own day', async () => {
      await addMeeting(owner.db, {
        organizerId: chi.id,
        roomId: rooms.hoaDao.id,
        title: 'Tới nửa đêm',
        start: '2026-12-30 23:00',
        end: '2026-12-31 00:00',
        expected: 2,
        guests: [{ id: binh.id, response: 'PENDING' }],
      });
      for (const person of [chi, binh]) {
        expect(await titles('2026-12-30', '2026-12-30', person)).toContain('Tới nửa đêm');
        expect(await titles('2026-12-31', '2026-12-31', person)).not.toContain('Tới nửa đêm');
      }
    });

    it('TC-3-46 AC-KT12-01 takes real dates, in order, 31 days at most', async () => {
      expect(await titles('2026-12-01', '2026-12-31', dung)).toEqual(['M2']);
      expect(await refusedFields('meetings?from=2026-12-01&to=2027-01-01')).toEqual(['to']);
      expect(await refusedFields('meetings?from=2026-12-29&to=2026-12-28')).toEqual(['to']);
      expect(await refusedFields('meetings?from=2026-02-31&to=2026-03-01')).toEqual(['from']);
      // The ends of what a date can say: nothing there, and no failure either.
      expect(await titles('0001-01-01', '0001-01-02', dung)).toEqual([]);
      expect(await titles('9999-12-31', '9999-12-31', dung)).toEqual([]);
    });
  });

  describe('the day of every room', () => {
    it('TC-3-47 AC-KT12-03 says what a room is busy with only to those in the meeting', async () => {
      const time = { startAt: vietnam('2026-12-29 09:00'), endAt: vietnam('2026-12-29 10:00') };
      const busyFor = async (person: Person) =>
        (await schedule('2026-12-29', person)).get('Hoa Mai')?.busy;
      expect(await busyFor(dung)).toEqual([{ ...time, meeting: null }]);
      for (const person of [binh, chi, an]) {
        expect(await busyFor(person)).toEqual([{ ...time, meeting: { id: m1, title: 'M1' } }]);
      }
      const { text } = await get('rooms/schedule?date=2026-12-29', dung);
      expect(text).toContain(m2);
      expect(text).not.toContain(m1);
      expect(text).not.toContain('M1');
    });

    it('TC-3-48 AC-KT12-03 shows free rooms and rooms in maintenance, not retired ones', async () => {
      const day = await schedule('2026-12-29', binh);
      expect(day.get('Hoa Sen')?.busy).toEqual([]);
      expect(day.get('Phượng Vỹ')).toMatchObject({ status: 'MAINTENANCE', busy: [] });
      expect(day.has('Phòng Cũ')).toBe(false);
      expect(day.size).toBe(6);
    });

    it('TC-3-48 describes a room as the room page does, never with the check-in code', async () => {
      const { busy, ...room } = (await schedule('2026-12-29', chi)).get('Hoa Lan')!;
      expect(busy).toEqual([]);
      expect((await get(`rooms/${rooms.hoaLan.id}`, chi).expect(200)).body).toEqual(room);
      const { text } = await get('rooms/schedule?date=2026-12-29', chi);
      expect(text).not.toContain(rooms.hoaLan.checkInCode);
    });

    it('TC-3-49 AC-KT12-04 shows a meeting on both days when it crosses midnight', async () => {
      const time = { startAt: vietnam('2026-12-29 22:00'), endAt: vietnam('2026-12-30 01:00') };
      for (const date of ['2026-12-29', '2026-12-30']) {
        expect((await schedule(date, binh)).get('Hoa Cúc')?.busy).toEqual([
          { ...time, meeting: null },
        ]);
      }
      expect((await schedule('2026-12-31', binh)).get('Hoa Cúc')?.busy).toEqual([]);
      expect(await refusedFields('rooms/schedule?date=2026-02-31')).toEqual(['date']);
    });

    it('AC-KT12-03 keeps a room busy after check-in, not after a cancellation', async () => {
      const hour = { organizerId: dung.id, roomId: rooms.hoaSen.id, expected: 2 };
      await addMeeting(owner.db, {
        ...hour,
        start: '2026-12-29 07:00',
        end: '2026-12-29 08:00',
        status: 'CHECKED_IN',
      });
      await addMeeting(owner.db, {
        ...hour,
        start: '2026-12-29 08:00',
        end: '2026-12-29 09:00',
        status: 'CANCELLED',
      });
      const { busy } = (await schedule('2026-12-29', chi)).get('Hoa Sen')!;
      expect(busy.map(({ startAt }) => startAt)).toEqual([vietnam('2026-12-29 07:00')]);
    });

    it('lists the meetings of a room in the order they happen', async () => {
      await addMeeting(owner.db, {
        organizerId: dung.id,
        roomId: rooms.hoaMai.id,
        start: '2026-12-29 07:00',
        end: '2026-12-29 08:00',
        expected: 2,
      });
      const { busy } = (await schedule('2026-12-29', chi)).get('Hoa Mai')!;
      expect(busy.map(({ startAt }) => startAt)).toEqual([
        vietnam('2026-12-29 07:00'),
        vietnam('2026-12-29 09:00'),
      ]);
    });
  });
});
