import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { verifyPassword } from '../../src/identity/password.js';
import { openDatabase, type Database } from '../../src/platform/database/database.js';
import { seed, SEED_PASSWORD } from '../../src/seed/seed.js';
import { createTestDatabase } from '../support/database.js';

const MONDAY_MORNING = new Date('2027-01-04T09:15:00+07:00');

describe('TK-09 sample data', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let db: Database;
  let reader: Client;
  beforeEach(async () => {
    database = await createTestDatabase();
    db = openDatabase(database.url('meetdibs_app'));
    reader = new Client({ connectionString: database.url('meetdibs_owner') });
    await reader.connect();
  });
  afterEach(async () => {
    await reader.end();
    await db.destroy();
    await database.drop();
  });

  const count = async (from: string) => {
    const { rows } = await reader.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${from}`);
    return rows[0]!.n;
  };
  const totals = async () => ({
    rooms: await count('rooms'),
    equipment: await count('equipment'),
    users: await count('users'),
    meetings: await count('meetings'),
  });

  it('creates enough to work with, once, even when two commands run together', async () => {
    const results = await Promise.all([
      seed(db, MONDAY_MORNING, 'development'),
      seed(db, MONDAY_MORNING, 'development'),
    ]);
    expect(results.sort()).toEqual(['CREATED', 'EXISTS']);
    const first = await totals();
    expect(first.rooms).toBeGreaterThanOrEqual(10);
    expect(first.equipment).toBeGreaterThanOrEqual(20);
    expect(first.users).toBeGreaterThanOrEqual(30);
    expect(first.meetings).toBeGreaterThanOrEqual(50);
    expect(await seed(db, new Date('2027-02-04T09:15:00+07:00'), 'development')).toBe('EXISTS');
    expect(await totals()).toEqual(first);
  });

  it('TC-2-24 finds the kinds of equipment and the cancel reasons already there', async () => {
    const lists = async () => [await count('equipment_types'), await count('cancel_reasons')];
    expect(await lists()).toEqual([5, 5]);
    await seed(db, MONDAY_MORNING, 'development');
    await seed(db, MONDAY_MORNING, 'development');
    expect(await lists()).toEqual([5, 5]);
  });

  it('AC-US14-07 numbers every kind of equipment on its own', async () => {
    await seed(db, MONDAY_MORNING, 'development');
    const { rows } = await reader.query<{ code: string; assets: string[] }>(
      `SELECT t.code, array_agg(e.asset_code ORDER BY e.asset_code) AS assets
       FROM equipment_types t JOIN equipment e ON e.equipment_type_id = t.id GROUP BY t.code`,
    );
    expect(rows).toHaveLength(5);
    for (const { code, assets } of rows) {
      expect(assets).toEqual(assets.map((_, i) => `${code}-${String(i + 1).padStart(3, '0')}`));
    }
  });

  it.each(['production', undefined, ''])('refuses to run when NODE_ENV is %s', async (nodeEnv) => {
    await expect(seed(db, MONDAY_MORNING, nodeEnv)).rejects.toThrow('NODE_ENV');
    expect((await totals()).users).toBe(0);
  });

  it('contains only made-up people, and an administrator who can sign in', async () => {
    await seed(db, MONDAY_MORNING, 'test');
    expect(await count(`users WHERE email NOT LIKE '%.test'`)).toBe(0);
    const { rows } = await reader.query<{ password_hash: string }>(
      `SELECT c.password_hash FROM users u
       JOIN user_credentials c ON c.user_id = u.id
       JOIN user_roles ur ON ur.user_id = u.id
       JOIN roles r ON r.id = ur.role_id
       WHERE u.email = 'admin@meetdibs.test' AND u.status = 'ACTIVE' AND r.code = 'ADMIN'`,
    );
    expect(await verifyPassword(SEED_PASSWORD, rows[0]!.password_hash)).toBe(true);
  });

  // The database already refuses overlaps and impossible states; these are the rules it cannot see.
  it.each([
    ['on a working morning', '2027-01-04T09:15:00+07:00'],
    ['just after midnight', '2027-01-05T00:05:00+07:00'],
    ['on a Sunday evening', '2027-01-10T20:00:00+07:00'],
  ])('follows the booking rules when run %s', async (_, time) => {
    const now = new Date(time);
    await seed(db, now, 'development');
    const broken = async (sql: string) =>
      (await reader.query<Record<string, unknown>>(sql, sql.includes('$1') ? [now] : [])).rows;

    const organizersWithoutRole = `SELECT m.id FROM meetings m WHERE NOT EXISTS (
      SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = m.organizer_id AND r.code IN ('ORGANIZER', 'ADMIN'))`;
    const tooManyPeople = `SELECT m.id FROM meetings m
      JOIN room_bookings b ON b.meeting_id = m.id JOIN rooms r ON r.id = b.room_id
      LEFT JOIN meeting_participants p ON p.meeting_id = m.id AND p.response <> 'DECLINED'
      GROUP BY m.id, r.capacity HAVING greatest(m.expected_attendees, count(p.user_id) + 1) > r.capacity`;
    const organizerInvited = `SELECT m.id FROM meetings m
      JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = m.organizer_id`;
    const oddMinutes = `SELECT id FROM meetings WHERE extract(epoch FROM start_at)::bigint % 900 <> 0
      OR extract(epoch FROM end_at)::bigint % 900 <> 0`;
    const wrongState = `SELECT b.status, b.start_at FROM room_bookings b WHERE
      (b.status = 'CONFIRMED' AND b.start_at <= $1) OR
      (b.status = 'CHECKED_IN' AND NOT (b.start_at <= $1 AND b.end_at > $1)) OR
      (b.status IN ('CHECKED_OUT', 'NO_SHOW') AND b.end_at > $1) OR
      greatest(b.created_at, b.checked_in_at, b.checked_out_at, b.released_at) > $1`;
    const cancelMismatch = `SELECT m.id FROM meetings m JOIN room_bookings b ON b.meeting_id = m.id
      WHERE (m.status = 'CANCELLED') <> (b.status = 'CANCELLED')`;
    const fixedDeviceBooked = `SELECT b.id FROM equipment_bookings b
      JOIN equipment e ON e.id = b.equipment_id WHERE e.fixed_room_id IS NOT NULL OR e.status <> 'ACTIVE'`;
    const heldForNothing = `SELECT b.id FROM equipment_bookings b
      JOIN room_bookings r ON r.meeting_id = b.meeting_id
      WHERE (b.status = 'RESERVED') <> (r.status IN ('CONFIRMED', 'CHECKED_IN'))`;
    for (const sql of [
      organizersWithoutRole,
      tooManyPeople,
      organizerInvited,
      oddMinutes,
      wrongState,
      cancelMismatch,
      fixedDeviceBooked,
      heldForNothing,
    ]) {
      expect(await broken(sql), sql).toEqual([]);
    }
    expect(await count('room_bookings')).toBe(await count('meetings'));
    expect(await count(`room_bookings WHERE status = 'CONFIRMED'`)).toBeGreaterThan(20);
    expect(await count(`room_bookings WHERE status = 'CHECKED_OUT'`)).toBeGreaterThan(20);
    expect(await count(`room_bookings WHERE status = 'NO_SHOW'`)).toBeGreaterThan(0);
    expect(await count('equipment_bookings')).toBeGreaterThan(10);
  });
});
