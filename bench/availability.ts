import { Kysely, PostgresDialect, type CompiledQuery } from 'kysely';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AvailabilityQuery, findRooms } from '../src/booking/availability.js';
import { listMeetings } from '../src/booking/meetings.js';
import { readRoomSchedule } from '../src/booking/room-schedule.js';
import type { CurrentUser } from '../src/identity/sessions.js';
import { createCompany } from '../src/catalog/create-company.js';
import type { Queryable } from '../src/platform/database/database.js';
import { PlatformDatabase } from '../src/platform/database/platform-database.js';
import { startApp, WEB } from '../test/support/app.js';
import { COMPANY } from '../test/support/company.js';
import { momentAt } from '../test/support/moment.js';
import { connectOwner, PASSWORD } from '../test/support/people.js';

const NOW = new Date('2026-12-28T14:03:00+07:00');
const CALLS = 200;

/**
 * For each of two companies: 100 rooms with 10 meetings a day for 250 days, 160 of them past. Each room is taken 10
 * hours out of 14 and the free hours differ, so that every search finds some rooms and not others.
 * Every room has one built-in device, and the first 50 rooms take a movable one to each meeting.
 */
const OWN = `company_id = current_setting('app.company_id')::uuid`;
const FILL = `
  INSERT INTO rooms (name, capacity)
  SELECT 'Room ' || n, 4 + n % 20 FROM generate_series(1, 100) AS n;

  CREATE TEMP TABLE slots AS
  SELECT uuidv7() AS id, room.id AS room_id, start_at,
         start_at + interval '1 hour' AS end_at
  FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM rooms WHERE ${OWN}) AS room,
       generate_series(-160, 89) AS day,
       generate_series(0, 13) AS hour,
       LATERAL (SELECT timestamptz '2026-12-28 07:00+07' + make_interval(days => day, hours => hour)
                AS start_at) AS slot
  WHERE (hour + room.n * 3 + day + 160) % 14 < 10;

  INSERT INTO meetings (id, organizer_id, title, expected_attendees, start_at, end_at)
  SELECT id, (SELECT id FROM users WHERE ${OWN} LIMIT 1), 'Meeting', 4, start_at, end_at FROM slots;

  INSERT INTO room_bookings (meeting_id, room_id, start_at, end_at, status,
                             checked_in_at, checked_in_by, checked_out_at, released_at)
  SELECT id, room_id, start_at, end_at, CASE WHEN is_past THEN 'CHECKED_OUT' ELSE 'CONFIRMED' END,
         CASE WHEN is_past THEN start_at END, CASE WHEN is_past THEN (SELECT id FROM users WHERE ${OWN} LIMIT 1) END,
         CASE WHEN is_past THEN end_at END, CASE WHEN is_past THEN end_at END
  FROM slots, LATERAL (SELECT end_at < '2026-12-28 14:03+07' AS is_past) AS past;

  CREATE TEMP TABLE numbered AS
  SELECT room.id AS room_id, room.n, type.id AS type_id
  FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM rooms WHERE ${OWN}) AS room
  JOIN (SELECT id, row_number() OVER (ORDER BY name) AS n FROM equipment_types WHERE ${OWN}) AS type
    ON type.n = 1 + room.n % 5;

  INSERT INTO equipment (equipment_type_id, asset_code, name, fixed_room_id)
  SELECT type_id, 'FIXED-' || n, 'Built-in', room_id FROM numbered
  UNION ALL
  SELECT type_id, 'MOVABLE-' || n, 'Movable', NULL FROM numbered WHERE n <= 50;

  INSERT INTO equipment_bookings (meeting_id, equipment_id, start_at, end_at, status)
  SELECT slots.id, equipment.id, start_at, end_at,
         CASE WHEN end_at < '2026-12-28 14:03+07' THEN 'RELEASED' ELSE 'RESERVED' END
  FROM slots
  JOIN numbered USING (room_id)
  JOIN equipment ON ${OWN} AND asset_code = 'MOVABLE-' || n;
`;

let running: Awaited<ReturnType<typeof startApp>>;
let owner: Awaited<ReturnType<typeof connectOwner>>;
let base: string;
let companies: { id: string; cookie: string; types: string[]; rooms: Set<string> }[];

beforeAll(async () => {
  running = await startApp({ clock: { now: () => NOW } });
  base = `${await running.app.getUrl()}/api/v1`;
  const accountId = randomUUID();
  const { id: second } = await running.app
    .get(PlatformDatabase)
    .transaction()
    .execute(async (trx) => {
      const email = `${accountId}@example.test`;
      await trx.insertInto('accounts').values({ id: accountId, email }).execute();
      return createCompany(trx, { name: 'B', owner: { accountId, email, fullName: 'Giang' } });
    });
  const url = running.database.url('meetdibs_owner');
  owner = await connectOwner(url);
  // Both at the same time, so the rows of the two companies are mixed on disk as in real use.
  companies = await Promise.all(
    [COMPANY, second].map(async (id) => {
      const company = await connectOwner(url, id);
      const { db } = company;
      const { email } = await company.addUser({ roles: ['ORGANIZER'] });
      await db.query(FILL);
      const read = async (table: string) => {
        const { rows } = await db.query<{ id: string }>(
          `SELECT id FROM ${table} WHERE ${OWN} ORDER BY name`,
        );
        return rows.map((row) => row.id);
      };
      const [types, rooms] = [await read('equipment_types'), new Set(await read('rooms'))];
      await db.end();
      const login = await fetch(`${base}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: WEB },
        body: JSON.stringify({ email, password: PASSWORD }),
      });
      const cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
      return { id, cookie, types, rooms };
    }),
  );
  await owner.db.query('VACUUM ANALYZE');
}, 120_000);
afterAll(async () => {
  await owner.db.end();
  await running.stop();
});

/** The two companies take turns. */
const companyOf = (n: number) => companies[n % 2]!;
const headersOf = (n: number) => ({ cookie: companyOf(n).cookie, 'company-id': companyOf(n).id });

/** A different day, hour, length, number of people and pair of devices each time. */
function search(n: number) {
  const startAt = new Date('2026-12-29T07:00:00+07:00');
  startAt.setUTCDate(startAt.getUTCDate() + (n % 88));
  startAt.setUTCMinutes(startAt.getUTCMinutes() + 15 * (n % 48));
  const endAt = new Date(startAt.getTime() + 15 * 60_000 * (1 + (n % 8)));
  const { types } = companyOf(n);
  return {
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    attendees: String(1 + (n % 20)),
    equipment: [`${types[n % 5]}:1`, `${types[(n + 1) % 5]}:${1 + (n % 3)}`],
  };
}

it('TC-2-57 TC-N1-24 TR-17 TR-33 answers 95% of searches within 500 ms', async () => {
  const { rows } = await owner.db.query<{ bookings: number }>(
    'SELECT count(*)::integer AS bookings FROM room_bookings',
  );
  expect(rows[0]!.bookings).toBe(500_000);

  const times: number[] = [];
  let found = 0;
  for (let n = 0; n < CALLS; n++) {
    const { equipment, ...rest } = search(n);
    const query = new URLSearchParams(rest);
    for (const need of equipment) query.append('equipment', need);
    const start = performance.now();
    const response = await fetch(`${base}/rooms/availability?${query.toString()}`, {
      headers: headersOf(n),
    });
    const { rooms } = (await response.json()) as { rooms: { id: string }[] };
    times.push(performance.now() - start);
    expect(response.status).toBe(200);
    expect(rooms.filter(({ id }) => !companyOf(n).rooms.has(id))).toEqual([]);
    found += rooms.length;
  }
  times.sort((a, b) => a - b);
  const at = (share: number) => `${times[Math.ceil(CALLS * share) - 1]!.toFixed(1)} ms`;
  console.log(`${CALLS} searches, ${found / CALLS} rooms each on average`);
  console.log(`50%: ${at(0.5)}, 95%: ${at(0.95)}, slowest: ${at(1)}`);
  expect(times[Math.ceil(CALLS * 0.95) - 1]).toBeLessThan(500);
}, 120_000);

/** Runs the plan of every query that the work sends. */
async function explain(work: (db: Queryable) => Promise<unknown>) {
  const queries: CompiledQuery[] = [];
  // The app's own account, so the plans include the policies.
  const pool = new Pool({
    connectionString: running.database.url('meetdibs_app'),
    options: `-c app.company_id=${COMPANY}`,
  });
  const db = new Kysely({
    dialect: new PostgresDialect({ pool }),
    log: ({ query }) => void queries.push(query),
  });
  await work(db as Queryable);
  const plans: string[] = [];
  for (const { sql, parameters } of queries) {
    const plan = await pool.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, [
      ...parameters,
    ]);
    plans.push(plan.rows.map((row) => row['QUERY PLAN']).join('\n'));
  }
  await db.destroy();
  console.log(plans.join('\n\n'));
  return plans;
}

it('TC-2-57 TR-17 finds both overlaps through an index', async () => {
  const plans = await explain((db) =>
    findRooms(db, 90, NOW, {} as CurrentUser, AvailabilityQuery.parse(search(12))),
  );
  expect(plans).toHaveLength(2);
  expect(plans[0]).toContain('equipment_bookings_equipment_start_idx');
  expect(plans[1]).toContain('room_bookings_room_start_idx');
  for (const plan of plans) {
    expect(plan).toMatch(/Index Cond: .*start_at > .*start_at < /);
  }
  expect(plans.join()).not.toMatch(/Seq Scan on (room|equipment)_bookings/);
});

it('KT-12 answers 95% of room schedules within 500 ms', async () => {
  const times: number[] = [];
  for (let n = 0; n < CALLS; n++) {
    const date = search(n).startAt.slice(0, 10);
    const start = performance.now();
    const response = await fetch(`${base}/rooms/schedule?date=${date}`, {
      headers: headersOf(n),
    });
    const { rooms } = (await response.json()) as { rooms: { busy: unknown[] }[] };
    times.push(performance.now() - start);
    expect(rooms).toHaveLength(100);
    expect(rooms.flatMap(({ busy }) => busy)).toHaveLength(1000);
  }
  times.sort((a, b) => a - b);
  const at = (share: number) => `${times[Math.ceil(CALLS * share) - 1]!.toFixed(1)} ms`;
  console.log(`schedules: 50%: ${at(0.5)}, 95%: ${at(0.95)}, slowest: ${at(1)}`);
  expect(times[Math.ceil(CALLS * 0.95) - 1]).toBeLessThan(500);
}, 120_000);

it('KT-12 reads a day of every room, and a week of one person, without the whole history', async () => {
  // One person holds 2,500 meetings of the 500,000, and is invited to as many.
  const { id } = await owner.addUser({ roles: ['ORGANIZER'], password: false });
  await owner.db.query(
    `UPDATE meetings SET organizer_id = $1 WHERE id IN (
       SELECT meeting_id FROM room_bookings WHERE room_id = (SELECT id FROM rooms WHERE name = 'Room 1' AND ${OWN}))`,
    [id],
  );
  await owner.db.query(
    `INSERT INTO meeting_participants (meeting_id, user_id)
     SELECT meeting_id, $1 FROM room_bookings
     WHERE room_id = (SELECT id FROM rooms WHERE name = 'Room 2' AND ${OWN})`,
    [id],
  );
  await owner.db.query('VACUUM ANALYZE');
  const viewer = { id, roles: ['ORGANIZER'] } as CurrentUser;

  const day = await explain((db) => readRoomSchedule(db, viewer, { date: '2027-01-05' }));
  expect(day.join()).not.toMatch(/Seq Scan on (room_bookings|meetings)/);
  const week = await explain((db) =>
    listMeetings(db, momentAt(NOW), viewer, { from: '2027-01-04', to: '2027-01-10' }),
  );
  expect(week.join()).not.toMatch(/Seq Scan on (room_bookings|meetings)/);
}, 60_000);
