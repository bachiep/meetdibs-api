import { sql } from 'kysely';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';

const LIMIT = 50;

export const UpcomingQuery = z.strictObject({
  /** Only meetings with more people than this. */
  overCapacity: z.coerce.number().int().min(1).max(1000).optional(),
});
export type UpcomingQuery = z.infer<typeof UpcomingQuery>;

/** Meetings that have not ended yet: the nearest ones, and how many there are in all. */
export const UpcomingBookings = z.strictObject({
  total: z.int(),
  items: z.array(
    z.strictObject({
      meetingId: z.uuid(),
      title: z.string(),
      organizerName: z.string(),
      roomName: z.string(),
      startAt: z.iso.datetime(),
      endAt: z.iso.datetime(),
      attendees: z.int(),
    }),
  ),
});
export type UpcomingBookings = z.infer<typeof UpcomingBookings>;

/** The number planned, or everyone who has not declined plus the organizer when that is more. */
export const attendees = (
  planned = sql`m.expected_attendees`,
) => sql<number>`greatest(${planned}, 1 + (
  SELECT count(*) FROM meeting_participants p
  WHERE p.meeting_id = m.id AND p.user_id <> m.organizer_id AND p.response <> 'DECLINED'
))::integer`;

/** The number planned, or everyone who has not declined when that is more (BR-22). */
export async function countPeople(trx: Queryable, id: string, expected: number) {
  const { total } = await trx
    .selectFrom('meetings as m')
    .select(attendees(sql`${expected}::integer`).as('total'))
    .where('m.id', '=', id)
    .executeTakeFirstOrThrow();
  return total;
}

const upcoming = (db: Queryable, now: Date) =>
  db
    .selectFrom('room_bookings as b')
    .innerJoin('meetings as m', 'm.id', 'b.meeting_id')
    .innerJoin('users as u', 'u.id', 'm.organizer_id')
    .innerJoin('rooms as r', 'r.id', 'b.room_id')
    .select((eb) => [
      'm.id as meetingId',
      'm.title',
      'u.full_name as organizerName',
      'r.name as roomName',
      'b.start_at as startAt',
      'b.end_at as endAt',
      attendees().as('attendees'),
      eb.cast<number>(eb.fn.countAll().over(), 'integer').as('total'),
    ])
    .where('b.status', 'in', ['CONFIRMED', 'CHECKED_IN'])
    .where('b.end_at', '>', now)
    .orderBy('b.start_at')
    .orderBy('b.id')
    .limit(LIMIT);

async function read(query: ReturnType<typeof upcoming>): Promise<UpcomingBookings> {
  const rows = await query.execute();
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map((row) => ({
      meetingId: row.meetingId,
      title: row.title,
      organizerName: row.organizerName,
      roomName: row.roomName,
      startAt: row.startAt.toISOString(),
      endAt: row.endAt.toISOString(),
      attendees: row.attendees,
    })),
  };
}

export const upcomingInRoom = (
  db: Queryable,
  now: Date,
  roomId: string,
  { overCapacity }: UpcomingQuery = {},
) =>
  read(
    upcoming(db, now)
      .where('b.room_id', '=', roomId)
      .$if(overCapacity !== undefined, (query) => query.where(attendees(), '>', overCapacity!)),
  );

/** Meetings this person organizes. */
export const upcomingOrganizedBy = (db: Queryable, now: Date, organizerId: string) =>
  read(upcoming(db, now).where('m.organizer_id', '=', organizerId));

/** Meetings that booked this device. Built-in devices are never booked, only their room is. */
export const upcomingWithDevice = (db: Queryable, now: Date, deviceId: string) =>
  read(
    upcoming(db, now).where((eb) =>
      eb.exists(
        eb
          .selectFrom('equipment_bookings as d')
          .select('d.id')
          .whereRef('d.meeting_id', '=', 'm.id')
          .where('d.equipment_id', '=', deviceId)
          .where('d.status', '=', 'RESERVED'),
      ),
    ),
  );
