import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Meeting } from '../../src/booking/meetings.js';
import { checkIn as checkInTo, type CheckInAnswer } from '../../src/booking/check-in.js';
import { releaseRooms } from '../../src/booking/release-rooms.js';
import { Moments } from '../../src/booking/moment.js';
import { RoomReleaseJob } from '../../src/booking/room-release-job.js';
import { CompanyDatabases } from '../../src/platform/database/company-databases.js';
import type { CurrentUser } from '../../src/identity/sessions.js';
import { Heartbeat } from '../../src/platform/heartbeat.js';
import { COMPANY } from '../support/company.js';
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
import { momentAt } from '../support/moment.js';

const ROUNDS = 20;
const MINUTE = 60_000;

describe('checking in and giving rooms back', { timeout: 60_000 }, () => {
  let app: MeetingApp;
  let shared: Awaited<ReturnType<typeof addM1>>;
  /** Bình in Hoa Lan on D at 14:00–15:00 with W2; Chi accepted, Dũng declined. */
  let m4: string;
  let an: Person;
  let binh: Person;
  let chi: Person;
  let dung: Person;

  const heartbeat = () => app.app.get(Heartbeat);
  /** The job ran every minute from one time to the other, and found nothing to do. */
  const wasRunning = (from: string, to: string) => {
    const end = new Date(at(to)).getTime();
    for (let time = new Date(at(from)).getTime(); time <= end; time += MINUTE) {
      heartbeat().beat(new Date(time));
    }
  };
  const runJob = () => app.app.get(RoomReleaseJob).run();
  const lan = () => shared.rooms.hoaLan;
  const scan = (person = binh, more: object = {}, room = lan()) =>
    app.send('post', `rooms/${room.id}/check-in`, person, { code: room.checkInCode, ...more });
  const checkIn = async (person = binh, more: object = {}) => {
    const response = await scan(person, more);
    expect(response.body).not.toHaveProperty('code');
    expect(response.status).toBe(200);
    return response.body as CheckInAnswer;
  };
  const refusal = async (person = binh, more: object = {}, room = lan()) => {
    const before = await everything(app.owner.db);
    const response = await scan(person, more, room);
    expect(await everything(app.owner.db)).toEqual(before);
    return { status: response.status, ...(response.body as { code: string; details: object }) };
  };
  const read = async (id = m4, person = binh) =>
    (await app.ok('get', `meetings/${id}`, person)) as Meeting;
  const book = (person: Person, start: string, end: string, roomId = lan().id) =>
    app.send('post', 'meetings', person, {
      requestKey: randomUUID(),
      roomId,
      title: 'Thay chỗ',
      startAt: at(start),
      endAt: at(end),
      expectedAttendees: 2,
      equipment: [shared.need('Webcam')],
    });
  const add = (organizer: Person, start: string, end: string, more: object = {}) =>
    addMeeting(app.owner.db, {
      organizerId: organizer.id,
      roomId: lan().id,
      start: `2026-12-29 ${start}`,
      end: `2026-12-29 ${end}`,
      expected: 2,
      ...more,
    });

  beforeAll(async () => {
    app = await startMeetingApp();
    ({ an, binh, chi, dung } = app.people);
  });
  afterAll(() => app.stop());
  const prepare = async () => {
    shared = await addM1(app);
    // Only M4 matters here.
    await app.owner.db.query('TRUNCATE meetings CASCADE');
    m4 = await add(binh, '14:00', '15:00', {
      title: 'M4 kín',
      deviceIds: [shared.devices.w2],
      guests: [
        { id: chi.id, response: 'ACCEPTED' },
        { id: dung.id, response: 'DECLINED' },
      ],
    });
  };
  beforeEach(async () => {
    await prepare();
    wasRunning('2026-12-28 23:00', '13:00');
    app.setNow('14:00');
    wasRunning('13:00', '14:00');
  });
  afterEach(() => expectInvariants(app.owner.db));

  describe('the code of a room', () => {
    const path = () => `rooms/${lan().id}/check-in-code`;

    it('TC-5-01 AC-US11-07 a new code ends the old one, and is not in the log', async () => {
      const { code: old } = (await app.ok('get', path(), an)) as { code: string };
      expect(old).toBe(lan().checkInCode);
      const { code } = (await app.ok('post', path(), an)) as { code: string };
      expect(code).not.toBe(old);
      expect(await app.ok('get', path(), an)).toEqual({ code });
      expect(await refusal(binh, { code: old })).toMatchObject({
        code: 'INVALID_STATE',
        details: { reason: 'WRONG_CODE' },
      });
      await checkIn(binh, { code });
      expect(await audited(app.owner.db)).toEqual([
        { actor_id: an.id, action: 'CHECK_IN_CODE_CHANGED', target_id: lan().id, details: {} },
      ]);
      expect(app.logger.lines.join()).not.toContain(code);
    });

    it('TC-5-02 AC-US27-07 is for administrators', async () => {
      for (const person of [binh, chi]) {
        for (const method of ['get', 'post'] as const) {
          expect((await app.refused(method, path(), person)).status).toBe(403);
        }
      }
    });

    it('TC-5-03 AC-US27-07 is in no other answer', async () => {
      for (const person of [an, binh, chi]) {
        for (const url of [
          'rooms',
          `rooms/${lan().id}`,
          'rooms/schedule?date=2026-12-29',
          `meetings/${m4}`,
          'meetings?from=2026-12-29&to=2026-12-29',
        ]) {
          expect(JSON.stringify(await app.ok('get', url, person))).not.toContain(lan().checkInCode);
        }
      }
      expect(JSON.stringify(await checkIn())).not.toContain(lan().checkInCode);
    });
  });

  describe('checking in', () => {
    it('TC-5-04 AC-US27-01 AC-US27-02 opens ten minutes before, for a quarter after', async () => {
      app.setNow('13:49:59');
      expect(await refusal()).toMatchObject({
        code: 'INVALID_STATE',
        details: { reason: 'TOO_EARLY', opensAt: iso('13:50'), meetingId: m4 },
      });
      for (const time of ['13:50:00', '14:14:59']) {
        await prepare();
        wasRunning('14:00', '14:14');
        app.setNow(time);
        const { meeting, already } = await checkIn();
        expect(already).toBe(false);
        expect(meeting).toMatchObject({
          state: time < '14' ? 'CHECKED_IN' : 'IN_PROGRESS',
          checkIn: { checkedInAt: iso(time), deadline: iso('14:15') },
        });
      }
      await prepare();
      app.setNow('14:15:00');
      expect(await refusal()).toMatchObject({ details: { reason: 'TOO_LATE' } });
    });

    it('TC-5-06 AC-US27-02 names the right room at the wrong door', async () => {
      expect(await refusal(binh, {}, shared.rooms.hoaMai)).toMatchObject({
        code: 'INVALID_STATE',
        details: { reason: 'WRONG_ROOM', meetingId: m4, room: 'Hoa Lan' },
      });
    });

    it('TC-5-07 AC-US27-03 is for the people in the meeting', async () => {
      for (const person of [dung, an]) {
        const answer = await refusal(person);
        expect(answer).toMatchObject({
          code: 'INVALID_STATE',
          details: { reason: 'NOT_IN_MEETING' },
        });
        expect(JSON.stringify(answer)).not.toContain('M4');
      }
      await checkIn(chi);
    });

    it('TC-5-08 AC-US27-06 needs the code of this room', async () => {
      expect(await refusal(binh, { code: undefined })).toMatchObject({ code: 'VALIDATION_FAILED' });
      for (const code of ['x'.repeat(32), shared.rooms.hoaMai.checkInCode]) {
        expect(await refusal(binh, { code })).toMatchObject({ details: { reason: 'WRONG_CODE' } });
      }
    });

    it('TC-5-10 AC-US27-08 asks which one when two of mine are open', async () => {
      const before = await add(binh, '13:00', '14:00', { booked: '2026-12-29 13:45' });
      app.setNow('13:55');
      expect(await refusal()).toMatchObject({
        details: { reason: 'CHOOSE_MEETING', meetings: [{ id: before }, { id: m4 }] },
      });
      expect((await checkIn(binh, { meetingId: m4 })).meeting).toMatchObject({ id: m4 });
      expect(await read(before)).toMatchObject({ checkIn: { checkedInAt: null } });
    });

    it('TC-5-10 AC-US27-08 asks before checking in to the next meeting on a repeat scan', async () => {
      const next = await add(binh, '15:00', '16:00');
      expect((await checkIn()).meeting.id).toBe(m4);
      app.setNow('14:55');
      expect((await scan()).body).toMatchObject({
        details: { reason: 'CHOOSE_MEETING', meetings: [{ id: m4 }, { id: next }] },
      });
      expect(await checkIn(binh, { meetingId: m4 })).toMatchObject({ already: true });
      expect(await read(next)).toMatchObject({ checkIn: { checkedInAt: null } });
      expect(await checkIn(binh, { meetingId: next })).toMatchObject({
        already: false,
        meeting: { id: next },
      });
    });

    it('TC-5-11 AC-US27-08 does not ask about a meeting of someone else', async () => {
      await add(an, '13:00', '14:00', { booked: '2026-12-29 13:45' });
      app.setNow('13:55');
      expect((await checkIn()).meeting.id).toBe(m4);
    });

    it('TC-5-12 AC-US27-09 takes the first of two people and tells the second', async () => {
      for (let round = 0; round < ROUNDS; round++) {
        await prepare();
        const answers = await Promise.all([checkIn(binh), checkIn(chi)]);
        expect(answers.map(({ already }) => already).sort()).toEqual([false, true]);
      }
      const { rows } = await app.owner.db.query(
        'SELECT checked_in_at, checked_in_by FROM room_bookings',
      );
      app.setNow('14:20');
      expect(await checkIn()).toMatchObject({ already: true });
      expect(
        (await app.owner.db.query('SELECT checked_in_at, checked_in_by FROM room_bookings')).rows,
      ).toEqual(rows);
    });

    it('TC-5-13 AC-US27-10 says when the room was given back and whether it is free', async () => {
      wasRunning('14:00', '14:15');
      app.setNow('14:15');
      await runJob();
      app.setNow('14:20');
      const lost = { reason: 'RELEASED', meetingId: m4, releasedAt: iso('14:15') };
      expect(await refusal()).toMatchObject({ details: { ...lost, isFree: true } });
      expect((await book(dung, '14:15', '15:00')).status).toBe(201);
      expect(await refusal()).toMatchObject({ details: { ...lost, isFree: false } });
    });

    it('answers for a meeting that is not there as for one of others', async () => {
      const other = await add(an, '16:00', '17:00');
      const answers = [
        await refusal(binh, { meetingId: other }),
        await refusal(binh, { meetingId: randomUUID() }),
      ];
      expect(answers.map(({ status }) => status)).toEqual([404, 404]);
    });

    it.each(['cancel', 'move'])(
      'TC-5-17 AC-US27-01 AC-US02-04 only one happens when it meets a %s',
      async (rival) => {
        const { items } = (await app.ok('get', 'cancel-reasons', binh)) as {
          items: { id: string }[];
        };
        for (let round = 0; round < ROUNDS; round++) {
          await prepare();
          app.setNow('13:55');
          const [scanned, other] = await Promise.all([
            scan(chi),
            rival === 'cancel'
              ? app.send('post', `meetings/${m4}/cancel`, binh, { reasonId: items[0]!.id })
              : app.send('patch', `meetings/${m4}`, binh, {
                  version: 1,
                  startAt: at('16:00'),
                  endAt: at('17:00'),
                }),
          ]);
          expect([scanned.status, other.status].sort()).toEqual([200, 409]);
          await expectInvariants(app.owner.db);
        }
      },
    );

    it('TC-5-18 AC-US27-01 counts from the moment it was moved', async () => {
      await app.owner.db.query('TRUNCATE meetings CASCADE');
      const m5 = await add(binh, '16:00', '17:00', { roomId: shared.rooms.hoaCuc.id });
      app.setNow('14:14');
      wasRunning('14:00', '14:14');
      const body = { version: 1, startAt: at('14:00'), endAt: at('15:00') };
      expect(await app.ok('patch', `meetings/${m5}`, binh, body)).toMatchObject({
        checkIn: { opensAt: iso('13:50'), deadline: iso('14:29') },
      });
    });
  });

  describe('giving the room back', () => {
    const leave = (person = binh) => app.send('post', `meetings/${m4}/check-out`, person);

    it('TC-5-14 AC-US27-05 frees the room and the devices at once', async () => {
      app.setNow('13:55');
      await checkIn();
      app.setNow('14:30');
      expect((await leave()).body).toMatchObject({
        state: 'ENDED',
        checkIn: { checkedOutAt: iso('14:30') },
      });
      expect((await book(dung, '14:30', '15:30')).status).toBe(201);
    });

    it('TC-5-15 AC-US27-05 works before the start, once, for those in the meeting', async () => {
      expect((await leave()).body).toMatchObject({ code: 'INVALID_STATE' });
      app.setNow('13:55');
      await checkIn();
      expect((await leave(dung)).body).toMatchObject({ code: 'FORBIDDEN' });
      expect((await leave(an)).body).toMatchObject({ code: 'FORBIDDEN' });
      expect((await leave(chi)).status).toBe(200);
      expect((await book(dung, '14:00', '15:00')).status).toBe(201);
      app.setNow('13:58');
      expect((await leave()).body).toMatchObject({ checkIn: { checkedOutAt: iso('13:55') } });
    });

    it('TC-5-16 AC-US27-11 ends by itself, and the next one can come in', async () => {
      await checkIn();
      const next = await add(dung, '15:00', '16:00');
      app.setNow('14:55');
      expect((await checkIn(dung)).meeting.id).toBe(next);
      app.setNow('15:00');
      expect((await read()).state).toBe('ENDED');
    });

    it('TR-02 leaves all as it was when it fails half way', async () => {
      await checkIn();
      const before = await everything(app.owner.db);
      await whileBroken(app.owner.db, 'UPDATE', 'equipment_bookings', async () => {
        expect((await leave()).status).toBe(500);
      });
      expect(await everything(app.owner.db)).toEqual(before);
    });
  });

  describe('KT-04 releasing rooms nobody came to', () => {
    const job = async (time: string) => {
      app.setNow(time);
      await runJob();
      return (await read()).state;
    };
    /** The job really runs every minute, as in production. */
    const runEveryMinute = async (from: string, to: string) => {
      const end = new Date(at(to)).getTime();
      for (let time = new Date(at(from)).getTime(); time <= end; time += MINUTE) {
        app.setTime(new Date(time));
        await runJob();
      }
    };
    const jobsUntil = async (from: string, to: string) => {
      await runEveryMinute(from, to);
      return (await read()).state;
    };

    it('TC-5-19 AC-KT04-01 releases at the deadline and tells the organizer', async () => {
      wasRunning('14:00', '14:14');
      expect(await job('14:14:59')).toBe('AWAITING_CHECK_IN');
      expect(await told(app.owner.db)).toEqual([]);
      expect(await job('14:15:00')).toBe('NO_SHOW');
      expect(await told(app.owner.db)).toEqual([
        { who: 'Bình', type: 'ROOM_RELEASED', payload: { version: 1, releasedAt: iso('14:15') } },
      ]);
      expect(await read()).toMatchObject({ checkIn: { releasedAt: iso('14:15') }, equipment: [] });
      expect((await book(dung, '14:15', '15:00')).status).toBe(201);
    });

    it('leaves a meeting that was checked in, cancelled or is not due', async () => {
      await checkIn();
      await add(an, '16:00', '17:00');
      await add(an, '12:00', '13:00', { status: 'CANCELLED' });
      const before = await everything(app.owner.db);
      wasRunning('14:00', '14:15');
      expect(await job('14:16')).toBe('IN_PROGRESS');
      expect(await everything(app.owner.db)).toEqual(before);
    });

    it('TC-5-20 AC-KT04-02 checks in or releases, never both', async () => {
      const db = app.app.get(CompanyDatabases).open(COMPANY);
      // The person is one moment before the deadline and the job at it.
      const moment = (now: string) => momentAt(new Date(at(now)), new Date(at('13:00')));
      const user = { id: binh.id, roles: ['ORGANIZER' as const] };
      for (let round = 0; round < ROUNDS; round++) {
        await prepare();
        const [scanned] = await Promise.allSettled([
          checkInTo(db, moment('14:14:59'), user as CurrentUser, lan().id, {
            code: lan().checkInCode,
          }),
          releaseRooms(db, moment('14:15:00')),
        ]);
        const { rows } = await app.owner.db.query('SELECT status FROM room_bookings');
        expect(rows).toEqual([
          { status: scanned.status === 'fulfilled' ? 'CHECKED_IN' : 'NO_SHOW' },
        ]);
        await expectInvariants(app.owner.db);
      }
    });

    it('TC-5-21 AC-KT04-03 releases and tells once', async () => {
      wasRunning('14:00', '14:15');
      app.setNow('14:15');
      const db = app.app.get(CompanyDatabases).open(COMPANY);
      await Promise.all([runJob(), releaseRooms(db, app.app.get(Moments).current())]);
      const after = await everything(app.owner.db);
      await job('14:16');
      expect(await everything(app.owner.db)).toEqual(after);
      expect(after.notifications).toHaveLength(1);
    });

    it('TC-5-22 AC-KT04-05 waits a quarter after the system was down', async () => {
      wasRunning('2026-12-28 23:00', '13:45');
      expect(await jobsUntil('14:20', '14:34')).toBe('AWAITING_CHECK_IN');
      expect(await read()).toMatchObject({ checkIn: { deadline: iso('14:35') } });
      expect(await job('14:35')).toBe('NO_SHOW');

      await prepare();
      wasRunning('2026-12-28 23:00', '13:45');
      await jobsUntil('14:20', '14:30');
      await checkIn();
      expect(await jobsUntil('14:31', '14:36')).toBe('IN_PROGRESS');
    });

    it('TC-5-23 AC-KT04-05 never blames who could not check in at all', async () => {
      wasRunning('2026-12-28 23:00', '13:45');
      expect(await jobsUntil('15:10', '15:30')).toBe('ENDED');
      expect(await told(app.owner.db)).toEqual([]);
    });

    it('TC-5-24 AC-KT04-05 counts again when only the database was down', async () => {
      const { db } = app.owner;
      await db.query('REVOKE SELECT ON companies FROM meetdibs_platform');
      try {
        await runEveryMinute('14:01', '14:11');
      } finally {
        await db.query('GRANT SELECT ON companies TO meetdibs_platform');
      }
      expect(await jobsUntil('14:12', '14:26')).toBe('AWAITING_CHECK_IN');
      expect(await job('14:27')).toBe('NO_SHOW');
    });

    it('TC-5-25 AC-KT04-04 cannot be asked for from outside', async () => {
      for (const path of ['jobs', 'jobs/release', 'rooms/release', 'meetings/release']) {
        const response = await app.send('post', path, an);
        expect([404, 405]).toContain(response.status);
      }
    });
  });
});
