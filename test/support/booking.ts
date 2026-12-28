import type { Client } from 'pg';

/**
 * The booking transaction in plain SQL, used to prove the design before the booking service exists.
 * Lock order for every flow: meeting, room, then devices by id.
 */
export interface BookingRequest {
  organizer: string;
  room: string;
  /** One free device is picked for each type. */
  deviceTypes?: string[];
  requestKey?: string;
  lockRoom?: boolean;
  /** Awaited after BEGIN and before the first write, so that all sessions start together. */
  gate?: () => Promise<unknown>;
}

export type BookingResult =
  | { ok: true; meeting: string; attempts: number }
  | { ok: false; code: string; rule: string | undefined; attempts: number };

const START = '2027-03-01 09:00+07';
const END = '2027-03-01 10:00+07';
const MAX_ATTEMPTS = 3;

class NoFreeDevice extends Error {
  readonly code = 'NO_FREE_DEVICE';
}

class RoomClosed extends Error {
  readonly code = 'ROOM_CLOSED';
}

async function attemptBooking(db: Client, request: BookingRequest): Promise<string> {
  const { organizer, room, deviceTypes = [], requestKey, lockRoom = true } = request;
  const created = await db.query<{ id: string }>(
    `INSERT INTO meetings (organizer_id, title, expected_attendees, start_at, end_at, request_key, request_hash)
     VALUES ($1, 'Test', 4, $2, $3, $4::text, CASE WHEN $4::text IS NOT NULL THEN 'hash' END)
     ON CONFLICT (organizer_id, request_key) DO NOTHING RETURNING id`,
    [organizer, START, END, requestKey],
  );
  const meeting = created.rows[0]?.id;
  if (!meeting) {
    const existing = await db.query<{ id: string }>(
      'SELECT id FROM meetings WHERE organizer_id = $1 AND request_key = $2',
      [organizer, requestKey],
    );
    return existing.rows[0]!.id;
  }

  if (lockRoom) {
    const locked = await db.query<{ status: string }>(
      'SELECT status FROM rooms WHERE id = $1 FOR NO KEY UPDATE',
      [room],
    );
    if (locked.rows[0]?.status !== 'ACTIVE') throw new RoomClosed();
  }

  const devices: string[] = [];
  for (const type of deviceTypes) {
    const free = await db.query<{ id: string }>(
      `SELECT e.id FROM equipment e
       WHERE e.equipment_type_id = $1 AND e.status = 'ACTIVE' AND NOT EXISTS (
         SELECT 1 FROM equipment_bookings b
         WHERE b.equipment_id = e.id AND b.status = 'RESERVED' AND b.start_at < $3 AND b.end_at > $2)
       ORDER BY e.id LIMIT 1`,
      [type, START, END],
    );
    if (!free.rows[0]) throw new NoFreeDevice();
    devices.push(free.rows[0].id);
  }
  await db.query(
    'SELECT id FROM equipment WHERE id = ANY($1::uuid[]) ORDER BY id FOR NO KEY UPDATE',
    [devices],
  );

  await db.query(
    'INSERT INTO room_bookings (meeting_id, room_id, start_at, end_at) VALUES ($1, $2, $3, $4)',
    [meeting, room, START, END],
  );
  await db.query(
    `INSERT INTO equipment_bookings (meeting_id, equipment_id, start_at, end_at)
     SELECT $1, device, $3, $4 FROM unnest($2::uuid[]) AS device ORDER BY device`,
    [meeting, devices, START, END],
  );
  return meeting;
}

export async function book(db: Client, request: BookingRequest): Promise<BookingResult> {
  for (let attempts = 1; ; attempts++) {
    try {
      await db.query('BEGIN');
      if (attempts === 1) await request.gate?.();
      const meeting = await attemptBooking(db, request);
      await db.query('COMMIT');
      return { ok: true, meeting, attempts };
    } catch (error) {
      await db.query('ROLLBACK');
      const { code = 'UNKNOWN', constraint } = error as { code?: string; constraint?: string };
      // Someone took the chosen device first: start over and pick another. A taken room is final.
      if (constraint === 'equipment_bookings_no_overlap' && attempts < MAX_ATTEMPTS) continue;
      return { ok: false, code, rule: constraint, attempts };
    }
  }
}
