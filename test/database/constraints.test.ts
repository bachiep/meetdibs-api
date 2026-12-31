import { DatabaseError, type Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectTo } from '../support/company.js';
import { createTestDatabase } from '../support/database.js';

const USER = '00000000-0000-7000-8000-000000000001';
const OTHER_USER = '00000000-0000-7000-8000-000000000002';
const ROOM_A = '00000000-0000-7000-8000-00000000000a';
const ROOM_B = '00000000-0000-7000-8000-00000000000b';
const DEVICE = '00000000-0000-7000-8000-0000000000e1';
const REASON = '00000000-0000-7000-8000-0000000000c1';

const EXCLUSION = '23P01';
const CHECK = '23514';
const UNIQUE = '23505';
const FOREIGN_KEY = '23503';
const RESTRICT = '23001';
const NOT_NULL = '23502';

describe('database constraints', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Client;

  beforeAll(async () => {
    database = await createTestDatabase();
    db = await connectTo(database.url('meetdibs_owner'));
    await db.query(`
      INSERT INTO accounts (id, email) VALUES ('${USER}', 'an@example.test'), ('${OTHER_USER}', 'binh@example.test');
      INSERT INTO users (id, account_id, email, full_name, status) VALUES
        ('${USER}', '${USER}', 'an@example.test', 'Test User', 'ACTIVE'),
        ('${OTHER_USER}', '${OTHER_USER}', 'binh@example.test', 'Second User', 'ACTIVE');
      INSERT INTO rooms (id, name, capacity) VALUES ('${ROOM_A}', 'Room A', 8), ('${ROOM_B}', 'Room B', 8);
      INSERT INTO equipment_types (id, name, code) VALUES ('00000000-0000-7000-8000-0000000000e0', 'Projector', 'PJ');
      INSERT INTO equipment (id, equipment_type_id, asset_code, name)
        VALUES ('${DEVICE}', '00000000-0000-7000-8000-0000000000e0', 'PJ-01', 'Projector 1');
      INSERT INTO cancel_reasons (id, code, name) VALUES ('${REASON}', 'TEST_REASON', 'Test reason');
    `);
  });

  afterAll(async () => {
    await db.end();
    await database.drop();
  });

  beforeEach(() => db.query('BEGIN'));
  afterEach(() => db.query('ROLLBACK'));

  /** Runs the action, expects it to break exactly this rule, and keeps the transaction usable. */
  async function expectViolation(action: () => Promise<unknown>, code: string, rule?: string) {
    await db.query('SAVEPOINT attempt');
    const error: unknown = await action().then(
      () => undefined,
      (reason: unknown) => reason,
    );
    await db.query('ROLLBACK TO SAVEPOINT attempt');
    expect(error, 'the statement should have been rejected').toBeInstanceOf(DatabaseError);
    const { code: gotCode, constraint, column } = error as DatabaseError;
    expect({ code: gotCode, rule: constraint ?? column }).toEqual({
      code,
      rule: rule ?? constraint ?? column,
    });
  }

  type MeetingInput = Partial<{
    organizer: string;
    title: string;
    description: string;
    attendees: number | null;
    start: string;
    end: string;
    requestKey: string;
    requestHash: string;
  }>;

  async function insertMeeting(input: MeetingInput = {}) {
    const result = await db.query<{ id: string }>(
      `INSERT INTO meetings (organizer_id, title, description, expected_attendees, start_at, end_at, request_key, request_hash, requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $1) RETURNING id`,
      [
        input.organizer ?? USER,
        input.title ?? 'Test',
        input.description,
        input.attendees === undefined ? 4 : input.attendees,
        input.start ?? '2027-03-01 09:00+07',
        input.end ?? '2027-03-01 10:00+07',
        input.requestKey,
        input.requestHash,
      ],
    );
    return result.rows[0]!.id;
  }

  async function book(room: string, start: string, end: string, status = 'CONFIRMED') {
    const id = await insertMeeting({ start, end });
    await db.query(
      `INSERT INTO room_bookings (meeting_id, room_id, start_at, end_at, status, checked_in_at, checked_out_at, released_at)
       VALUES ($1, $2, $3, $4, $5,
         CASE WHEN $5 IN ('CHECKED_IN', 'CHECKED_OUT') THEN $3::timestamptz END,
         CASE WHEN $5 = 'CHECKED_OUT' THEN $3::timestamptz END,
         CASE WHEN $5 IN ('CHECKED_OUT', 'NO_SHOW', 'CANCELLED') THEN $3::timestamptz END)`,
      [id, room, start, end, status],
    );
    return id;
  }

  const bookNine = (room = ROOM_A, status = 'CONFIRMED') =>
    book(room, '2027-03-01 09:00+07', '2027-03-01 10:00+07', status);

  const reserveDevice = (meeting: string, status = 'RESERVED') =>
    db.query(
      `INSERT INTO equipment_bookings (meeting_id, equipment_id, start_at, end_at, status)
       SELECT id, $2, start_at, end_at, $3 FROM meetings WHERE id = $1`,
      [meeting, DEVICE, status],
    );

  it('T1 rejects an overlap in the same room', async () => {
    await bookNine();
    await expectViolation(
      () => book(ROOM_A, '2027-03-01 09:45+07', '2027-03-01 10:30+07'),
      EXCLUSION,
      'room_bookings_no_overlap',
    );
  });

  it('T2 allows back-to-back meetings', async () => {
    await bookNine();
    await book(ROOM_A, '2027-03-01 10:00+07', '2027-03-01 11:00+07');
  });

  it('T3 allows the same time in another room', async () => {
    await bookNine();
    await bookNine(ROOM_B);
  });

  it('T4 frees the slot once a booking is released', async () => {
    for (const status of ['CANCELLED', 'NO_SHOW', 'CHECKED_OUT', 'CHECKED_IN']) {
      await bookNine(ROOM_A, status);
    }
    await expectViolation(() => bookNine(), EXCLUSION, 'room_bookings_no_overlap');
  });

  it('T5 rejects empty, reversed, too short and too long meetings', async () => {
    for (const [start, end] of [
      ['09:00', '09:00'],
      ['10:00', '09:00'],
      ['09:00', '09:14'],
      ['09:00', '17:01'],
    ]) {
      await expectViolation(
        () => book(ROOM_A, `2027-03-01 ${start}+07`, `2027-03-01 ${end}+07`),
        CHECK,
        'meetings_duration_check',
      );
    }
    await book(ROOM_A, '2027-03-01 09:00+07', '2027-03-01 17:00+07');
  });

  it('T6 keeps the booking time equal to the meeting time', async () => {
    const id = await insertMeeting();
    await expectViolation(
      () =>
        db.query(
          `INSERT INTO room_bookings (meeting_id, room_id, start_at, end_at) VALUES ($1, $2, '2027-03-01 09:00+07', '2027-03-01 09:30+07')`,
          [id, ROOM_A],
        ),
      FOREIGN_KEY,
      'room_bookings_meeting_time_fkey',
    );
  });

  it('T7 moves room and equipment bookings when a meeting is rescheduled', async () => {
    const id = await bookNine();
    await reserveDevice(id);
    await db.query(
      `UPDATE meetings SET start_at = '2027-03-01 14:00+07', end_at = '2027-03-01 15:00+07' WHERE id = $1`,
      [id],
    );
    const { rows } = await db.query(
      `SELECT start_at, end_at FROM room_bookings WHERE meeting_id = $1
       UNION ALL SELECT start_at, end_at FROM equipment_bookings WHERE meeting_id = $1`,
      [id],
    );
    const moved = {
      start_at: new Date('2027-03-01T14:00+07:00'),
      end_at: new Date('2027-03-01T15:00+07:00'),
    };
    expect(rows).toEqual([moved, moved]);
  });

  it('T8 rejects rescheduling into a taken slot and keeps the old time', async () => {
    await bookNine();
    const id = await book(ROOM_A, '2027-03-01 13:00+07', '2027-03-01 14:00+07');
    await expectViolation(
      () =>
        db.query(
          `UPDATE meetings SET start_at = '2027-03-01 09:30+07', end_at = '2027-03-01 10:30+07' WHERE id = $1`,
          [id],
        ),
      EXCLUSION,
      'room_bookings_no_overlap',
    );
    const { rows } = await db.query('SELECT start_at FROM meetings WHERE id = $1', [id]);
    expect(rows).toEqual([{ start_at: new Date('2027-03-01T13:00+07:00') }]);
  });

  it('T9 treats emails that differ only by case as duplicates', async () => {
    await expectViolation(
      () => db.query(`INSERT INTO accounts (email) VALUES ('AN@example.test')`),
      UNIQUE,
      'accounts_email_lower_key',
    );
    await expectViolation(
      () =>
        db.query(`WITH a AS (INSERT INTO accounts (email) VALUES ('dup@example.test') RETURNING id)
          INSERT INTO users (account_id, email, full_name) SELECT id, 'AN@example.test', 'Dup' FROM a`),
      UNIQUE,
      'users_email_lower_key',
    );
  });

  it('T10 blocks the next day when a meeting crosses midnight in Vietnam', async () => {
    await book(ROOM_A, '2027-01-05 23:30+07', '2027-01-06 00:30+07');
    const { rows } = await db.query(
      `SELECT r.name FROM rooms r
       WHERE r.status = 'ACTIVE' AND NOT EXISTS (
         SELECT 1 FROM room_bookings b
         WHERE b.room_id = r.id AND b.status IN ('CONFIRMED', 'CHECKED_IN')
           AND b.start_at < '2027-01-06 01:00+07' AND b.end_at > '2027-01-06 00:00+07')
       ORDER BY r.name`,
    );
    expect(rows).toEqual([{ name: 'Room B' }]);
  });

  it('T11 keeps one device out of two rooms at once', async () => {
    const first = await bookNine();
    const second = await book(ROOM_B, '2027-03-01 09:30+07', '2027-03-01 10:30+07');
    await reserveDevice(first);
    await expectViolation(() => reserveDevice(second), EXCLUSION, 'equipment_bookings_no_overlap');
  });

  it('T12 makes a cancelled meeting say who, when and why', async () => {
    const id = await bookNine();
    for (const change of [`status = 'CANCELLED'`, 'cancelled_at = now()']) {
      await expectViolation(
        () => db.query(`UPDATE meetings SET ${change} WHERE id = $1`, [id]),
        CHECK,
        'meetings_cancel_check',
      );
    }
    await db.query(
      `UPDATE meetings SET status = 'CANCELLED', cancelled_at = now(), cancelled_by = organizer_id, cancel_reason_id = $2 WHERE id = $1`,
      [id, REASON],
    );
  });

  it('T13 keeps check-in state and timestamps in agreement', async () => {
    const id = await bookNine();
    for (const status of ['CHECKED_IN', 'NO_SHOW']) {
      await expectViolation(
        () => db.query('UPDATE room_bookings SET status = $2 WHERE meeting_id = $1', [id, status]),
        CHECK,
        'room_bookings_state_check',
      );
    }
  });

  it('T14 refuses to delete a room with history', async () => {
    await bookNine();
    await expectViolation(
      () => db.query('DELETE FROM rooms WHERE id = $1', [ROOM_A]),
      RESTRICT,
      'room_bookings_room_id_fkey',
    );
  });

  it('T15 gives every room its own unguessable check-in code', async () => {
    const { rows } = await db.query<{ check_in_code: string }>('SELECT check_in_code FROM rooms');
    expect(new Set(rows.map((row) => row.check_in_code)).size).toBe(2);
    expect(rows.every((row) => row.check_in_code.length >= 32)).toBe(true);
    await expectViolation(
      () => db.query(`UPDATE rooms SET check_in_code = 'room-a' WHERE id = $1`, [ROOM_A]),
      CHECK,
      'rooms_check_in_code_check',
    );
    await expectViolation(
      () =>
        db.query(`UPDATE rooms SET check_in_code = repeat('x', 32) WHERE id IN ($1, $2)`, [
          ROOM_A,
          ROOM_B,
        ]),
      UNIQUE,
      'rooms_check_in_code_key',
    );
  });

  it('T16 requires a positive number of attendees', async () => {
    await expectViolation(() => insertMeeting({ attendees: null }), NOT_NULL, 'expected_attendees');
    await expectViolation(
      () => insertMeeting({ attendees: 0 }),
      CHECK,
      'meetings_expected_attendees_check',
    );
    await insertMeeting({ attendees: 1 });
  });

  it('T17 limits the length of title and description', async () => {
    await insertMeeting({ title: 'ộ'.repeat(200), description: 'ộ'.repeat(2000) });
    await expectViolation(
      () => insertMeeting({ title: 'ộ'.repeat(201) }),
      CHECK,
      'meetings_title_check',
    );
    await expectViolation(
      () => insertMeeting({ description: 'ộ'.repeat(2001) }),
      CHECK,
      'meetings_description_check',
    );
  });

  it('T18 creates one meeting per person for a repeated request key', async () => {
    const request = { requestKey: 'k1', requestHash: 'h1' };
    await insertMeeting(request);
    await expectViolation(() => insertMeeting(request), UNIQUE, 'meetings_request_key');
    await insertMeeting({ ...request, organizer: OTHER_USER });
    await expectViolation(
      () => insertMeeting({ requestKey: 'k2' }),
      CHECK,
      'meetings_request_check',
    );
  });

  it('T19 dates a departure and anonymizes only people who left', async () => {
    await bookNine();
    const change = (set: string) => db.query(`UPDATE users SET ${set} WHERE id = $1`, [USER]);
    await expectViolation(() => change(`status = 'INACTIVE'`), CHECK, 'users_deactivated_check');
    await expectViolation(() => change('deactivated_at = now()'), CHECK, 'users_deactivated_check');
    await expectViolation(
      () => change('anonymized_at = now(), account_id = NULL'),
      CHECK,
      'users_anonymized_check',
    );
    await change(`status = 'INACTIVE', deactivated_at = now()`);
    const anonymize = `full_name = 'Former user', email = id || '@anonymized.invalid', anonymized_at = now()`;
    await expectViolation(() => change(anonymize), CHECK, 'users_account_check');
    await change(`${anonymize}, account_id = NULL`);
    const { rowCount } = await db.query(
      'SELECT m.id FROM meetings m JOIN room_bookings b ON b.meeting_id = m.id WHERE m.organizer_id = $1',
      [USER],
    );
    expect(rowCount).toBe(1);
    // The account is still there, so the same person can join again.
    await db.query(
      `INSERT INTO users (account_id, email, full_name) VALUES ($1, 'an@example.test', 'New User')`,
      [USER],
    );
  });

  it('T20 keeps one room per meeting and one row per device', async () => {
    const id = await bookNine();
    await expectViolation(
      () =>
        db.query(
          `INSERT INTO room_bookings (meeting_id, room_id, start_at, end_at) SELECT id, $2, start_at, end_at FROM meetings WHERE id = $1`,
          [id, ROOM_B],
        ),
      UNIQUE,
      'room_bookings_meeting_key',
    );
    await reserveDevice(id, 'RELEASED');
    await expectViolation(
      () => reserveDevice(id),
      UNIQUE,
      'equipment_bookings_meeting_equipment_key',
    );
    await db.query(
      `INSERT INTO equipment_bookings (meeting_id, equipment_id, start_at, end_at)
       SELECT id, $2, start_at, end_at FROM meetings WHERE id = $1
       ON CONFLICT (meeting_id, equipment_id) DO UPDATE SET status = 'RESERVED'`,
      [id, DEVICE],
    );
    const { rows } = await db.query('SELECT status FROM equipment_bookings');
    expect(rows).toEqual([{ status: 'RESERVED' }]);
  });

  it('T20 keeps invitations and notifications consistent', async () => {
    const id = await insertMeeting();
    await expectViolation(
      () =>
        db.query(
          `INSERT INTO meeting_participants (meeting_id, user_id, response) VALUES ($1, $2, 'ACCEPTED')`,
          [id, OTHER_USER],
        ),
      CHECK,
      'meeting_participants_responded_check',
    );
    const notify = () =>
      db.query(`INSERT INTO notifications (user_id, type, dedupe_key) VALUES ($1, 'TEST', 'd1')`, [
        USER,
      ]);
    await notify();
    await expectViolation(notify, UNIQUE, 'notifications_dedupe_key_key');
    await expectViolation(
      () => db.query(`UPDATE notifications SET status = 'SENT' WHERE dedupe_key = 'd1'`),
      CHECK,
      'notifications_sent_check',
    );
  });
});
