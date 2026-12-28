import { sql } from 'kysely';
import { z } from 'zod';
import { Room, selectOpenRooms } from '../catalog/rooms.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { checkBookingTime } from './booking-time.js';

const Time = z.iso.datetime({ offset: true }).transform((text) => new Date(text));

export const AvailabilityQuery = z.strictObject({
  startAt: Time,
  endAt: Time,
  attendees: z.coerce.number().int().min(1).max(1000),
  /** The meeting being moved: its own booking does not count. */
  excludeMeetingId: z.uuid().optional(),
});
export type AvailabilityQuery = z.infer<typeof AvailabilityQuery>;

export const Availability = z.strictObject({
  /** The least spare seats first. */
  rooms: z.array(Room),
  /** The first condition that left no room at all. */
  noneBecause: z.enum(['TOO_SMALL', 'BUSY']).nullable(),
});
export type Availability = z.infer<typeof Availability>;

export async function findRooms(
  db: Queryable,
  now: Date,
  user: CurrentUser,
  { startAt, endAt, attendees, excludeMeetingId }: AvailabilityQuery,
): Promise<Availability> {
  const fields = checkBookingTime({ startAt, endAt, now });
  if (fields.length > 0) {
    throw new AppError('VALIDATION_FAILED', 'Khung giờ này không đặt được.', { fields });
  }
  if (excludeMeetingId) await requireOwnMeeting(db, user, excludeMeetingId);

  const largeEnough = selectOpenRooms(db).where('r.capacity', '>=', attendees);
  const rooms = await largeEnough
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('room_bookings as b')
            .select('b.id')
            .whereRef('b.room_id', '=', 'r.id')
            // Written like the constraint room_bookings_no_overlap, so that its index is used.
            .where('b.status', 'in', [sql.lit('CONFIRMED'), sql.lit('CHECKED_IN')])
            .where(
              sql<boolean>`tstzrange(b.start_at, b.end_at, '[)') && tstzrange(${startAt}, ${endAt}, '[)')`,
            )
            .$if(excludeMeetingId !== undefined, (query) =>
              query.where('b.meeting_id', '<>', excludeMeetingId!),
            ),
        ),
      ),
    )
    .orderBy('r.capacity')
    .orderBy('r.name')
    .orderBy('r.id')
    .execute();
  if (rooms.length > 0) return { rooms, noneBecause: null };

  const anyLargeEnough = await largeEnough.limit(1).executeTakeFirst();
  return { rooms, noneBecause: anyLargeEnough ? 'BUSY' : 'TOO_SMALL' };
}

/** Says the same whether the meeting is not theirs or does not exist. */
async function requireOwnMeeting(db: Queryable, user: CurrentUser, id: string) {
  const meeting = await db
    .selectFrom('meetings')
    .select('organizer_id')
    .where('id', '=', id)
    .executeTakeFirst();
  if (meeting && (meeting.organizer_id === user.id || user.roles.includes('ADMIN'))) return;
  throw new AppError('NOT_FOUND', 'Không tìm thấy cuộc họp.');
}
