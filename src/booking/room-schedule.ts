import { sql } from 'kysely';
import { z } from 'zod';
import { Room, selectRoomsInUse } from '../catalog/rooms.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Queryable } from '../platform/database/database.js';
import { DAY, startOfDay } from './booking-time.js';
import { overlaps } from './free-devices.js';

/** A Vietnamese day. */
export const RoomScheduleQuery = z.strictObject({ date: z.iso.date() });
export type RoomScheduleQuery = z.infer<typeof RoomScheduleQuery>;

export const RoomSchedule = z.strictObject({
  rooms: z.array(
    Room.extend({
      busy: z.array(
        z.strictObject({
          startAt: z.iso.datetime(),
          endAt: z.iso.datetime(),
          /** Null for a meeting of others: they only see that the room is taken. */
          meeting: z.strictObject({ id: z.uuid(), title: z.string() }).nullable(),
        }),
      ),
    }),
  ),
});
export type RoomSchedule = z.infer<typeof RoomSchedule>;

export async function readRoomSchedule(
  db: Queryable,
  viewer: CurrentUser,
  { date }: RoomScheduleQuery,
): Promise<RoomSchedule> {
  const startAt = startOfDay(date);
  const day = { startAt, endAt: new Date(startAt.getTime() + DAY) };
  const rooms = await selectRoomsInUse(db).orderBy('r.name').orderBy('r.id').execute();
  const bookings = await db
    .selectFrom('rooms as r')
    .innerJoin('room_bookings as b', 'b.room_id', 'r.id')
    .innerJoin('meetings as m', 'm.id', 'b.meeting_id')
    .leftJoin('meeting_participants as p', (join) =>
      join.onRef('p.meeting_id', '=', 'm.id').on('p.user_id', '=', viewer.id),
    )
    .select([
      'r.id as roomId',
      'b.start_at as startAt',
      'b.end_at as endAt',
      'm.id as meetingId',
      'm.title',
      'm.organizer_id as organizerId',
      'p.user_id as guestId',
    ])
    .where('b.status', 'in', [sql.lit('CONFIRMED'), sql.lit('CHECKED_IN')])
    .where(overlaps(day))
    .orderBy('b.start_at')
    .execute();
  const seesAll = viewer.roles.includes('ADMIN');
  return {
    rooms: rooms.map((room) => ({
      ...room,
      busy: bookings
        .filter(({ roomId }) => roomId === room.id)
        .map(({ startAt, endAt, meetingId, title, organizerId, guestId }) => ({
          startAt: startAt.toISOString(),
          endAt: endAt.toISOString(),
          meeting:
            seesAll || organizerId === viewer.id || guestId !== null
              ? { id: meetingId, title }
              : null,
        })),
    })),
  };
}
