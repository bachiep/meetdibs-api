import { Kysely, PostgresDialect, type CompiledQuery } from 'kysely';
import { Pool } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { AvailabilityQuery, findRooms } from '../src/booking/availability.js';
import type { CurrentUser } from '../src/identity/sessions.js';
import type { Queryable } from '../src/platform/database/database.js';
import { startApp, WEB } from '../test/support/app.js';
import { connectOwner, PASSWORD } from '../test/support/people.js';

const NOW = new Date('2026-12-28T14:03:00+07:00');
const CALLS = 200;

/**
 * 100 rooms with 10 meetings a day for 250 days, 160 of them in the past. Each room is taken 10
 * hours out of 14 and the free hours differ, so that every search finds some rooms and not others.
 */
const FILL = `
  INSERT INTO rooms (name, capacity)
  SELECT 'Room ' || n, 4 + n % 20 FROM generate_series(1, 100) AS n;

  CREATE TEMP TABLE slots AS
  SELECT uuidv7() AS id, room.id AS room_id, start_at,
         start_at + interval '1 hour' AS end_at
  FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM rooms) AS room,
       generate_series(-160, 89) AS day,
       generate_series(0, 13) AS hour,
       LATERAL (SELECT timestamptz '2026-12-28 07:00+07' + make_interval(days => day, hours => hour)
                AS start_at) AS slot
  WHERE (hour + room.n * 3 + day + 160) % 14 < 10;

  INSERT INTO meetings (id, organizer_id, title, expected_attendees, start_at, end_at)
  SELECT id, (SELECT id FROM users LIMIT 1), 'Meeting', 4, start_at, end_at FROM slots;

  INSERT INTO room_bookings (meeting_id, room_id, start_at, end_at, status,
                             checked_in_at, checked_in_by, checked_out_at, released_at)
  SELECT id, room_id, start_at, end_at, CASE WHEN is_past THEN 'CHECKED_OUT' ELSE 'CONFIRMED' END,
         CASE WHEN is_past THEN start_at END, CASE WHEN is_past THEN (SELECT id FROM users LIMIT 1) END,
         CASE WHEN is_past THEN end_at END, CASE WHEN is_past THEN end_at END
  FROM slots, LATERAL (SELECT end_at < '2026-12-28 14:03+07' AS is_past) AS past;
`;

let running: Awaited<ReturnType<typeof startApp>>;
let owner: Awaited<ReturnType<typeof connectOwner>>;
let base: string;
let cookie: string;

beforeAll(async () => {
  running = await startApp({ clock: { now: () => NOW } });
  owner = await connectOwner(running.database.url('meetdibs_owner'));
  const { email } = await owner.addUser({ roles: ['ORGANIZER'] });
  await owner.db.query(FILL);
  await owner.db.query('VACUUM ANALYZE');

  base = `${await running.app.getUrl()}/api/v1`;
  const login = await fetch(`${base}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: WEB },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
}, 120_000);
afterAll(async () => {
  await owner.db.end();
  await running.stop();
});

/** A different day, hour, length and number of people each time. */
function search(n: number) {
  const startAt = new Date('2026-12-29T07:00:00+07:00');
  startAt.setUTCDate(startAt.getUTCDate() + (n % 88));
  startAt.setUTCMinutes(startAt.getUTCMinutes() + 15 * (n % 48));
  const endAt = new Date(startAt.getTime() + 15 * 60_000 * (1 + (n % 8)));
  return {
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    attendees: String(1 + (n % 20)),
  };
}

it('TC-2-57 TR-17 answers 95% of searches within 500 ms', async () => {
  const { rows } = await owner.db.query<{ bookings: number }>(
    'SELECT count(*)::integer AS bookings FROM room_bookings',
  );
  expect(rows[0]!.bookings).toBe(250_000);

  const times: number[] = [];
  let found = 0;
  for (let n = 0; n < CALLS; n++) {
    const query = new URLSearchParams(search(n));
    const start = performance.now();
    const response = await fetch(`${base}/rooms/availability?${query.toString()}`, {
      headers: { cookie },
    });
    const { rooms } = (await response.json()) as { rooms: unknown[] };
    times.push(performance.now() - start);
    expect(response.status).toBe(200);
    found += rooms.length;
  }
  times.sort((a, b) => a - b);
  const at = (share: number) => `${times[Math.ceil(CALLS * share) - 1]!.toFixed(1)} ms`;
  console.log(`${CALLS} searches, ${found / CALLS} rooms each on average`);
  console.log(`50%: ${at(0.5)}, 95%: ${at(0.95)}, slowest: ${at(1)}`);
  expect(times[Math.ceil(CALLS * 0.95) - 1]).toBeLessThan(500);
}, 120_000);

it('TC-2-57 TR-17 finds the overlap through an index', async () => {
  const queries: CompiledQuery[] = [];
  const pool = new Pool({ connectionString: running.database.url('meetdibs_app') });
  const db = new Kysely({
    dialect: new PostgresDialect({ pool }),
    log: ({ query }) => void queries.push(query),
  });
  await findRooms(db as Queryable, NOW, {} as CurrentUser, AvailabilityQuery.parse(search(12)));
  const { sql, parameters } = queries[0]!;
  const plan = await pool.query<{ 'QUERY PLAN': string }>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`, [
    ...parameters,
  ]);
  await db.destroy();
  const text = plan.rows.map((row) => row['QUERY PLAN']).join('\n');
  console.log(text);
  expect(text).toContain('room_bookings_no_overlap');
  expect(text).not.toContain('Seq Scan on room_bookings');
});
