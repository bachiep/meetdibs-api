import { Kysely, PostgresDialect } from 'kysely';
import { randomUUID } from 'node:crypto';
import type { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { bookMeeting } from '../../src/booking/book-meeting.js';
import type { Meeting } from '../../src/booking/meetings.js';
import type { DB } from '../../src/platform/database/schema.js';
import { connectTo } from '../support/company.js';
import { asAdmin, createTestDatabase } from '../support/database.js';
import { momentAt } from '../support/moment.js';

const SESSIONS = 50;
const ROUNDS = 20;
const GATE = 7;

const id = (kind: number, index: number) =>
  `00000000-0000-7000-8000-${kind.toString(16).padStart(4, '0')}${index.toString(16).padStart(8, '0')}`;
const person = (index: number) => id(1, index);
const USER = person(0);
const room = (index: number) => id(2, index);
const PROJECTOR = id(3, 0);
const MICROPHONE = id(3, 1);

const ROOM_TAKEN = { code: 'ROOM_UNAVAILABLE', details: { reason: 'BOOKED' } };
const NO_DEVICE = { code: 'EQUIPMENT_UNAVAILABLE', details: { missing: [{ free: 0 }] } };

/** Lets the service use one session, as if its pool held only that one. */
const databaseOn = (client: Client) =>
  new Kysely<DB>({
    dialect: new PostgresDialect({
      pool: {
        options: {},
        connect: () => Promise.resolve(Object.assign(client, { release: () => undefined })),
        end: () => Promise.resolve(),
      },
    }),
  });

describe(`${SESSIONS} sessions booking at the same moment`, { timeout: 60_000 }, () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: Client;
  let sessions: Client[];
  let holder: Client;

  beforeAll(async () => {
    database = await createTestDatabase();
    // Finds deadlocks after 20 ms instead of 1 s. Same outcome, only the waiting is shorter.
    await asAdmin(`ALTER DATABASE ${database.name} SET deadlock_timeout = '20ms'`);
    owner = await connectTo(database.url('meetdibs_owner'));
    holder = await connectTo(database.url('meetdibs_app'));
    sessions = await Promise.all(
      Array.from({ length: SESSIONS }, () => connectTo(database.url('meetdibs_app'))),
    );
    await owner.query(
      `WITH a AS (
         INSERT INTO accounts (id, email)
         SELECT i::uuid, i || '@example.test' FROM unnest($1::text[]) AS i RETURNING id, email)
       INSERT INTO users (id, account_id, email, full_name, status)
       SELECT id, id, email, 'An', 'ACTIVE' FROM a`,
      [Array.from({ length: SESSIONS }, (_, index) => person(index))],
    );
    await owner.query(
      `INSERT INTO rooms (id, name, capacity) SELECT i::uuid, 'Room ' || n, 8 FROM unnest($1::text[]) WITH ORDINALITY AS r(i, n)`,
      [Array.from({ length: SESSIONS }, (_, index) => room(index))],
    );
    await owner.query(`
      INSERT INTO equipment_types (id, name, code) VALUES
        ('${PROJECTOR}', 'Projector', 'PJ'), ('${MICROPHONE}', 'Microphone', 'MI');
      INSERT INTO equipment (id, equipment_type_id, asset_code, name) VALUES
        ('${id(4, 0)}', '${PROJECTOR}', 'PJ-1', 'Projector 1'),
        ('${id(4, 1)}', '${MICROPHONE}', 'MC-1', 'Microphone 1'),
        ('${id(4, 2)}', '${MICROPHONE}', 'MC-2', 'Microphone 2');
    `);
  }, 30_000);

  afterAll(async () => {
    await Promise.all([owner, holder, ...sessions].map((client) => client.end()));
    await database.drop();
  });

  beforeEach(async () => {
    await reset();
    await owner.query(`UPDATE equipment SET status = 'ACTIVE'`);
  });

  const reset = () => owner.query('TRUNCATE equipment_bookings, room_bookings, meetings CASCADE');

  /** Holds every session at a lock until all of them are waiting, then lets them go at once. */
  async function together<T>(
    count: number,
    run: (gate: () => Promise<unknown>, index: number) => Promise<T>,
  ) {
    await owner.query('SELECT pg_advisory_lock($1)', [GATE]);
    const running = sessions
      .slice(0, count)
      .map((client, index) =>
        run(() => client.query('SELECT pg_advisory_xact_lock_shared($1)', [GATE]), index),
      );
    try {
      await expect
        .poll(
          async () => {
            const { rows } = await owner.query<{ waiting: number }>(
              `SELECT count(*)::int AS waiting FROM pg_locks
               WHERE locktype = 'advisory' AND NOT granted
                 AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`,
            );
            return rows[0]?.waiting;
          },
          { interval: 5, timeout: 10_000 },
        )
        .toBe(count);
    } finally {
      await owner.query('SELECT pg_advisory_unlock($1)', [GATE]);
    }
    return Promise.all(running);
  }

  /** Writes a booking of the first room as code that forgot to lock it would. */
  async function writeBooking(client: Client) {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO meetings (organizer_id, title, expected_attendees, start_at, end_at)
       VALUES ($1, 'Test', 4, '2027-03-01 09:00+07', '2027-03-01 10:00+07') RETURNING id`,
      [USER],
    );
    await client.query(
      `INSERT INTO room_bookings (meeting_id, room_id, start_at, end_at)
       VALUES ($1, $2, '2027-03-01 09:00+07', '2027-03-01 10:00+07')`,
      [rows[0]!.id, room(0)],
    );
  }

  /** Calls the real service, holding every room until all the calls are waiting for a lock. */
  async function bookForReal(
    requests: { by: string; room: string; key?: string; devices?: string[] }[],
  ) {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM rooms ORDER BY id FOR NO KEY UPDATE');
    const running = Promise.allSettled(
      requests.map(({ by, room: roomId, key = randomUUID(), devices = [] }, index) =>
        bookMeeting(
          databaseOn(sessions[index]!),
          { bookingDaysAhead: 90, bookingMaxUpcoming: 30 },
          momentAt(new Date('2027-02-28T09:00:00+07:00')),
          { id: by, email: '', fullName: 'An', roles: ['ORGANIZER'] },
          {
            requestKey: key,
            roomId,
            title: 'Test',
            description: null,
            startAt: new Date('2027-03-01T09:00:00+07:00'),
            endAt: new Date('2027-03-01T10:00:00+07:00'),
            expectedAttendees: 4,
            meetingUrl: null,
            inviteeIds: [],
            equipment: devices.map((typeId) => ({ typeId, count: 1 })),
          },
        ),
      ),
    );
    try {
      await expect
        .poll(
          async () => {
            const { rows } = await owner.query<{ waiting: number }>(
              `SELECT count(DISTINCT l.pid)::int AS waiting FROM pg_locks l
               JOIN pg_stat_activity a ON a.pid = l.pid
               WHERE NOT l.granted AND a.datname = current_database()`,
            );
            return rows[0]?.waiting;
          },
          { interval: 5, timeout: 10_000 },
        )
        .toBe(requests.length);
    } finally {
      await holder.query('COMMIT');
    }
    const results = await running;
    return {
      booked: results.flatMap((result): Meeting[] =>
        result.status === 'fulfilled' ? [result.value] : [],
      ),
      refused: results.flatMap((result): unknown[] =>
        result.status === 'rejected' ? [result.reason] : [],
      ),
    };
  }

  const count = async (table: string) => {
    const { rows } = await owner.query<{ total: number }>(
      `SELECT count(*)::int AS total FROM ${table}`,
    );
    return rows[0]!.total;
  };

  async function overlaps() {
    const { rows } = await owner.query<{ id: string; other: string }>(
      `SELECT a.id, b.id AS other FROM room_bookings a
       JOIN room_bookings b ON b.room_id = a.room_id AND b.id > a.id
        AND a.start_at < b.end_at AND b.start_at < a.end_at
       WHERE a.status IN ('CONFIRMED', 'CHECKED_IN') AND b.status IN ('CONFIRMED', 'CHECKED_IN')`,
    );
    return rows;
  }

  const everyRound = async (check: () => Promise<void>) => {
    for (let round = 0; round < ROUNDS; round++) {
      await reset();
      await check();
      expect(await overlaps()).toEqual([]);
    }
  };

  it('C1 the constraint alone lets exactly one session in', async () => {
    await everyRound(async () => {
      const codes = await together(SESSIONS, async (gate, index) => {
        const client = sessions[index]!;
        await client.query('BEGIN');
        await gate();
        try {
          await writeBooking(client);
          await client.query('COMMIT');
          return 'BOOKED';
        } catch (error) {
          await client.query('ROLLBACK');
          return (error as { code: string }).code;
        }
      });
      const failures = codes.filter((code) => code !== 'BOOKED');
      expect(failures).toHaveLength(SESSIONS - 1);
      for (const code of failures) expect(['23P01', '40P01']).toContain(code);
      expect(await count('room_bookings')).toBe(1);
    });
  });

  it('C2 locking the room first removes deadlocks', async () => {
    await everyRound(async () => {
      const { booked, refused } = await bookForReal(
        sessions.map((_, index) => ({ by: person(index), room: room(0) })),
      );
      expect(booked).toHaveLength(1);
      for (const error of refused) expect(error).toMatchObject(ROOM_TAKEN);
      expect(await count('meetings')).toBe(1);
    });
  });

  it('C3 different rooms do not block each other', async () => {
    await everyRound(async () => {
      const { refused } = await bookForReal(
        sessions.map((_, index) => ({ by: person(index), room: room(index) })),
      );
      expect(refused).toEqual([]);
    });
  });

  it('C4 asking for the last two devices in opposite order never deadlocks', async () => {
    await owner.query(`UPDATE equipment SET status = 'MAINTENANCE' WHERE id = '${id(4, 2)}'`);
    await everyRound(async () => {
      const { refused } = await bookForReal([
        { by: person(0), room: room(0), devices: [PROJECTOR, MICROPHONE] },
        { by: person(1), room: room(1), devices: [MICROPHONE, PROJECTOR] },
      ]);
      expect(refused).toMatchObject([
        { ...NO_DEVICE, details: { missing: [{ free: 0 }, { free: 0 }] } },
      ]);
    });
  });

  it('C5 a missing device leaves nothing behind', async () => {
    await everyRound(async () => {
      const first = await bookForReal([{ by: USER, room: room(0), devices: [PROJECTOR] }]);
      expect(first.refused).toEqual([]);
      const second = await bookForReal([{ by: USER, room: room(1), devices: [PROJECTOR] }]);
      expect(second.refused).toMatchObject([NO_DEVICE]);
      expect([
        await count('meetings'),
        await count('room_bookings'),
        await count('equipment_bookings'),
      ]).toEqual([1, 1, 1]);
    });
  });

  it('C6 the slower session takes the other device', async () => {
    await everyRound(async () => {
      const { refused } = await bookForReal([
        { by: person(0), room: room(0), devices: [MICROPHONE] },
        { by: person(1), room: room(1), devices: [MICROPHONE] },
      ]);
      expect(refused).toEqual([]);
      const { rows } = await owner.query('SELECT DISTINCT equipment_id FROM equipment_bookings');
      expect(rows).toHaveLength(2);
      expect([await count('meetings'), await count('room_bookings')]).toEqual([2, 2]);
    });
  });

  it('C7 the same request sent twice makes one meeting and both succeed', async () => {
    await everyRound(async () => {
      const request = { by: USER, room: room(0), key: randomUUID() };
      const { booked } = await bookForReal([request, request]);
      expect(booked).toHaveLength(2);
      expect(booked[0]).toEqual(booked[1]);
      expect(await count('meetings')).toBe(1);
    });
  });

  it('checking in code only, without the constraint, books the room many times', async () => {
    await reset();
    await owner.query('ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_no_overlap');
    const sawFree = await together(SESSIONS, async (gate, index) => {
      const client = sessions[index]!;
      await client.query('BEGIN');
      const { rowCount } = await client.query('SELECT id FROM room_bookings WHERE room_id = $1', [
        room(0),
      ]);
      await gate();
      if (rowCount === 0) await writeBooking(client);
      await client.query('COMMIT');
      return rowCount === 0;
    });
    expect(sawFree.every(Boolean)).toBe(true);
    expect(await count('room_bookings')).toBe(SESSIONS);
  });
});
