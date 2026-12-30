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

describe('US-09 cancelling a meeting', { timeout: 60_000 }, () => {
  let app: MeetingApp;
  let shared: Awaited<ReturnType<typeof addM1>>;
  let an: Person;
  let binh: Person;
  let chi: Person;
  let dung: Person;
  let reasons: Map<string, string>;

  const path = (id = shared.m1) => `meetings/${id}/cancel`;
  const mistake = () => ({ reasonId: reasons.get('Đặt nhầm')! });
  const cancel = async (person = binh, body: object = mistake()) =>
    (await app.ok('post', path(), person, body)) as Meeting;
  const leavesAll = async (body: object, code: string, person = binh) => {
    const before = await everything(app.owner.db);
    const failure = await app.refused('post', path(), person, body);
    expect(failure.code).toBe(code);
    expect(await everything(app.owner.db)).toEqual(before);
    return failure;
  };
  const booking = (more: object = {}) => ({
    requestKey: randomUUID(),
    roomId: shared.rooms.hoaMai.id,
    title: 'Thay chỗ',
    startAt: at('09:00'),
    endAt: at('10:00'),
    expectedAttendees: 2,
    equipment: [shared.need('Webcam', 2)],
    ...more,
  });

  beforeAll(async () => {
    app = await startMeetingApp();
    ({ an, binh, chi, dung } = app.people);
    const { items } = (await app.ok('get', 'cancel-reasons', chi)) as {
      items: { id: string; name: string }[];
    };
    reasons = new Map(items.map(({ id, name }) => [name, id]));
  });
  afterAll(() => app.stop());
  beforeEach(async () => {
    app.setNow('2026-12-28 14:03');
    shared = await addM1(app);
  });
  afterEach(() => expectInvariants(app.owner.db));

  it('lists the reasons, the open one last', () => {
    expect([...reasons.keys()]).toEqual([
      'Thay đổi kế hoạch',
      'Không đủ người tham dự',
      'Chuyển sang họp trực tuyến',
      'Đặt nhầm',
      'Lý do khác',
    ]);
  });

  it('TC-4-17 AC-US09-01 frees the room and the devices at once and says why', async () => {
    const cancelled = await cancel(binh, { ...mistake(), note: '  Nhầm tuần  ' });
    expect(cancelled).toMatchObject({ state: 'CANCELLED', equipment: [], version: 2 });
    expect(await told(app.owner.db)).toEqual([
      {
        who: 'Chi',
        type: 'MEETING_CANCELLED',
        payload: { version: 2, reason: 'Đặt nhầm', note: 'Nhầm tuần' },
      },
    ]);
    expect(await audited(app.owner.db)).toEqual([]);
    await app.ok('post', 'meetings', dung, booking());
  });

  it('TC-4-18 AC-US09-02 needs a reason', async () => {
    await leavesAll({}, 'VALIDATION_FAILED');
    await leavesAll({ ...mistake(), note: 'x'.repeat(501) }, 'VALIDATION_FAILED');
    const { details } = await leavesAll({ reasonId: randomUUID() }, 'VALIDATION_FAILED');
    expect(details.fields).toEqual([{ path: 'reasonId', reason: 'unknown' }]);
  });

  it.each([
    ['UPDATE', 'meetings'],
    ['UPDATE', 'room_bookings'],
    ['UPDATE', 'equipment_bookings'],
    ['INSERT', 'notifications'],
    ['INSERT', 'audit_logs'],
  ])('TC-4-19 AC-US09-03 TR-02 leaves all when it fails after %s of %s', async (event, table) => {
    await whileBroken(app.owner.db, event, table, async () => {
      await leavesAll(mistake(), 'INTERNAL_ERROR', an);
    });
    await cancel(an);
  });

  it('TC-4-20 AC-US09-04 cancels once however often it is asked', async () => {
    await cancel();
    const after = await everything(app.owner.db);
    const again = await cancel(binh, { reasonId: reasons.get('Lý do khác') });
    expect(again.state).toBe('CANCELLED');
    expect(await everything(app.owner.db)).toEqual(after);

    shared = await addM1(app);
    const answers = await Promise.all([1, 2, 3, 4, 5].map(() => cancel()));
    expect(new Set(answers.map(({ state }) => state))).toEqual(new Set(['CANCELLED']));
    expect(await told(app.owner.db)).toHaveLength(1);
  });

  it('TC-4-21 AC-US09-05 still cancels while it waits for check-in', async () => {
    app.setNow('09:05');
    await cancel();
  });
  it.each([
    ['checked in', `status = 'CHECKED_IN', checked_in_at = now(), checked_in_by = $2`, '08:55'],
    ['a no-show', `status = 'NO_SHOW', released_at = now()`, '09:20'],
    ['over', `updated_at = now()`, '10:00'],
  ])('TC-4-21 AC-US09-05 refuses a meeting that is %s', async (_, set, now) => {
    const { db } = app.owner;
    await db.query(
      `UPDATE room_bookings SET ${set} WHERE meeting_id = $1 AND $2::uuid IS NOT NULL`,
      [shared.m1, binh.id],
    );
    if (set.includes('NO_SHOW')) {
      await db.query(`UPDATE equipment_bookings SET status = 'RELEASED'`);
    }
    app.setNow(now);
    await leavesAll(mistake(), 'INVALID_STATE');
  });

  it('TC-4-22 AC-US02-05 AC-US02-08 is for the organizer and administrators', async () => {
    const lan = await app.signIn('ORGANIZER', 'Lan');
    await leavesAll(mistake(), 'NOT_FOUND', lan);
    await leavesAll(mistake(), 'FORBIDDEN', chi);
    await leavesAll(mistake(), 'FORBIDDEN', dung);
    await cancel(an);
    expect(await told(app.owner.db)).toEqual([
      {
        who: 'Bình',
        type: 'MEETING_CANCELLED_BY_ADMIN',
        payload: { version: 2, actorId: an.id, reason: 'Đặt nhầm', note: null },
      },
      expect.objectContaining({ who: 'Chi', type: 'MEETING_CANCELLED' }),
    ]);
    expect(await audited(app.owner.db)).toEqual([
      {
        actor_id: an.id,
        action: 'MEETING_CANCELLED',
        target_id: shared.m1,
        details: { reasonId: mistake().reasonId },
      },
    ]);
  });

  it('TC-4-23 AC-US08-07 a repeated booking finds its cancelled meeting', async () => {
    const body = booking({ startAt: at('11:00'), endAt: at('12:00'), equipment: [] });
    const { id } = (await app.ok('post', 'meetings', dung, body)) as Meeting;
    await app.ok('post', path(id), dung, mistake());
    expect(await app.ok('post', 'meetings', dung, body)).toMatchObject({ id, state: 'CANCELLED' });
  });
});
