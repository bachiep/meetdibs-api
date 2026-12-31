import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Meeting } from '../../src/booking/meetings.js';
import { expectInvariants } from '../support/invariants.js';
import {
  addM1,
  at,
  audited,
  everything,
  startMeetingApp,
  told,
  whileBroken,
  type MeetingApp,
  type Person,
} from '../support/meeting-app.js';
import { addMeeting } from '../support/meetings.js';

describe('US-02 giving a meeting to another organizer', { timeout: 60_000 }, () => {
  let app: MeetingApp;
  let shared: Awaited<ReturnType<typeof addM1>>;
  let an: Person;
  let binh: Person;
  let chi: Person;
  let dung: Person;

  const path = () => `meetings/${shared.m1}/organizer`;
  const give = async (userId: string, version = 1) =>
    (await app.ok('put', path(), an, { version, userId })) as Meeting;
  const leavesAll = async (userId: string, code: string, person = an, version = 1) => {
    const before = await everything(app.owner.db);
    const failure = await app.refused('put', path(), person, { version, userId });
    expect(failure.code).toBe(code);
    expect(await everything(app.owner.db)).toEqual(before);
    return failure;
  };

  beforeAll(async () => {
    app = await startMeetingApp({ BOOKING_MAX_UPCOMING: '3' });
    ({ an, binh, chi, dung } = app.people);
  });
  afterAll(() => app.stop());
  beforeEach(async () => {
    app.setNow('2026-12-28 14:03');
    shared = await addM1(app);
  });
  afterEach(() => expectInvariants(app.owner.db));

  it('TC-4-24 AC-US02-11 the new organizer has it, the old one does not', async () => {
    expect(await give(dung.id)).toMatchObject({
      organizer: { id: dung.id, fullName: 'Dũng' },
      version: 2,
    });
    expect(await app.ok('get', `meetings/${shared.m1}`, dung)).toMatchObject({ myResponse: null });
    await app.ok('patch', `meetings/${shared.m1}`, dung, { version: 2, title: 'Của Dũng' });
    expect((await app.refused('get', `meetings/${shared.m1}`, binh)).status).toBe(404);
    const payload = { version: 2, actorId: an.id };
    expect(await told(app.owner.db)).toEqual([
      { who: 'Bình', type: 'ORGANIZER_REMOVED', payload },
      { who: 'Dũng', type: 'ORGANIZER_ASSIGNED', payload },
    ]);
    expect(await audited(app.owner.db)).toEqual([
      {
        actor_id: an.id,
        action: 'MEETING_ORGANIZER_CHANGED',
        target_id: shared.m1,
        details: { from: binh.id, to: dung.id },
      },
    ]);
  });

  it('TC-4-25 AC-US02-12 is for administrators, and for someone who may book', async () => {
    await leavesAll(dung.id, 'FORBIDDEN', binh);
    const why = async (userId: string) =>
      (await leavesAll(userId, 'VALIDATION_FAILED')).details.fields;
    expect(await why(chi.id)).toEqual([{ path: 'userId', reason: 'CANNOT_BOOK' }]);
    const locked = await app.owner.addUser({ status: 'LOCKED', roles: ['ORGANIZER'] });
    expect(await why(locked.id)).toEqual([{ path: 'userId', reason: 'NOT_ACTIVE' }]);
    expect(await why(randomUUID())).toEqual([{ path: 'userId', reason: 'unknown' }]);
    await leavesAll(dung.id, 'MEETING_CHANGED', an, 7);
    app.setNow('10:00');
    await leavesAll(dung.id, 'INVALID_STATE');
  });

  it('TC-4-25 AC-US02-12 may still be given while it goes on', async () => {
    shared = await addM1(app, { status: 'CHECKED_IN' });
    app.setNow('09:30');
    await give(dung.id);
  });

  it('changes nothing for the organizer it already has', async () => {
    const before = await everything(app.owner.db);
    expect(await give(binh.id)).toMatchObject({ version: 1 });
    expect(await everything(app.owner.db)).toEqual(before);
  });

  it('tells an administrator who takes it over nothing', async () => {
    await give(an.id);
    expect((await told(app.owner.db)).map(({ who }) => who)).toEqual(['Bình']);
  });

  it('TC-4-26 AC-US02-11 passes the limit of coming meetings, which then holds', async () => {
    for (const day of ['30', '31']) {
      await addMeeting(app.owner.db, {
        organizerId: dung.id,
        roomId: shared.rooms.hoaCuc.id,
        start: `2026-12-${day} 09:00`,
        end: `2026-12-${day} 10:00`,
        expected: 2,
      });
    }
    await addMeeting(app.owner.db, {
      organizerId: dung.id,
      roomId: shared.rooms.hoaCuc.id,
      start: '2026-12-29 13:00',
      end: '2026-12-29 14:00',
      expected: 2,
    });
    await give(dung.id);
    const more = {
      requestKey: randomUUID(),
      roomId: shared.rooms.hoaLan.id,
      title: 'Thêm',
      startAt: at('15:00'),
      endAt: at('16:00'),
      expectedAttendees: 2,
    };
    expect((await app.refused('post', 'meetings', dung, more)).code).toBe('BOOKING_LIMIT_REACHED');
  });

  describe('AC-US08-07 a request sent again after its meeting was given away', () => {
    const GIVEN_AWAY = {
      status: 409,
      code: 'BOOKING_ALREADY_TRANSFERRED',
      details: {},
    };
    const request = () => ({
      requestKey: randomUUID(),
      roomId: shared.rooms.hoaLan.id,
      title: 'Họp gửi lại',
      startAt: at('15:00'),
      endAt: at('16:00'),
      expectedAttendees: 2,
    });
    const book = async (person: Person, body: object) =>
      (await app.ok('post', 'meetings', person, body)) as Meeting;
    const transfer = (id: string, version: number, person: Person) =>
      app.ok('put', `meetings/${id}/organizer`, an, { version, userId: person.id });

    it('makes no second meeting, even when the room is free again, and tells nothing', async () => {
      const body = request();
      const { id } = await book(binh, body);
      await transfer(id, 1, dung);
      const moved = { version: 2, startAt: at('17:00'), endAt: at('18:00') };
      await app.ok('patch', `meetings/${id}`, dung, moved);
      const before = await everything(app.owner.db);
      expect(await app.refused('post', 'meetings', binh, body)).toMatchObject(GIVEN_AWAY);
      const changed = { ...body, title: 'Tên khác' };
      expect(await app.refused('post', 'meetings', binh, changed)).toMatchObject(GIVEN_AWAY);
      expect(await everything(app.owner.db)).toEqual(before);
    });

    it('answers with the meeting again once it is given back', async () => {
      const body = request();
      const { id } = await book(binh, body);
      await transfer(id, 1, dung);
      await transfer(id, 2, binh);
      expect(await book(binh, body)).toMatchObject({ id, version: 3 });
    });

    it('leaves the same key free for the new organizer', async () => {
      const body = request();
      const { id } = await book(binh, body);
      await transfer(id, 1, dung);
      const own = await book(dung, { ...body, roomId: shared.rooms.hoaCuc.id });
      expect(own.id).not.toBe(id);
      expect(await app.refused('post', 'meetings', binh, body)).toMatchObject(GIVEN_AWAY);
    });

    it('knows a meeting booked by the version before, which did not write who asked', async () => {
      const body = request();
      const { id } = await book(binh, body);
      await app.owner.db.query('UPDATE meetings SET requested_by = NULL WHERE id = $1', [id]);
      expect(await book(binh, body)).toMatchObject({ id });
      await transfer(id, 1, dung);
      expect(await app.refused('post', 'meetings', binh, body)).toMatchObject(GIVEN_AWAY);
    });
  });

  it.each([
    ['UPDATE', 'meetings'],
    ['DELETE', 'meeting_participants'],
    ['INSERT', 'notifications'],
    ['INSERT', 'audit_logs'],
  ])('TR-02 leaves all as it was when it fails after %s of %s', async (event, table) => {
    await whileBroken(app.owner.db, event, table, async () => {
      await leavesAll(dung.id, 'INTERNAL_ERROR');
    });
  });
});
