import { sql } from 'kysely';
import { z } from 'zod';
import { selectOpenRooms } from '../catalog/rooms.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { checkBookingTime } from './booking-time.js';
import { rankRooms, Suggestion, type Need } from './rank-rooms.js';

const Time = z.iso.datetime({ offset: true }).transform((text) => new Date(text));

/** `<equipment type id>:<count>`. */
const EquipmentNeed = z
  .string()
  .regex(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}:([1-9][0-9]?|100)$/)
  .transform((text) => ({ typeId: text.slice(0, 36), count: Number(text.slice(37)) }));
type EquipmentNeed = z.infer<typeof EquipmentNeed>;

export const AvailabilityQuery = z.strictObject({
  startAt: Time,
  endAt: Time,
  attendees: z.coerce.number().int().min(1).max(1000),
  /** The meeting being moved: its own booking does not count. */
  excludeMeetingId: z.uuid().optional(),
  /** Repeated for each type; written once, it arrives as plain text. */
  equipment: z
    .preprocess(
      (value) => (typeof value === 'string' ? [value] : value),
      z
        .array(EquipmentNeed)
        .max(20)
        .refine((needs) => new Set(needs.map(({ typeId }) => typeId)).size === needs.length),
    )
    .default([]),
});
export type AvailabilityQuery = z.infer<typeof AvailabilityQuery>;

export const Availability = z.strictObject({
  /** The best fit first. */
  rooms: z.array(Suggestion),
  /** The first condition that left no room at all. */
  noneBecause: z.enum(['TOO_SMALL', 'BUSY', 'NO_EQUIPMENT']).nullable(),
});
export type Availability = z.infer<typeof Availability>;

// Written like the constraints room_bookings_no_overlap and equipment_bookings_no_overlap, and so
// are the conditions on `status` beside it, so that their indexes are used.
const overlaps = (startAt: Date, endAt: Date) =>
  sql<boolean>`tstzrange(b.start_at, b.end_at, '[)') && tstzrange(${startAt}, ${endAt}, '[)')`;

export async function findRooms(
  db: Queryable,
  now: Date,
  user: CurrentUser,
  query: AvailabilityQuery,
): Promise<Availability> {
  const { startAt, endAt, attendees, excludeMeetingId } = query;
  const fields = checkBookingTime({ startAt, endAt, now });
  if (fields.length > 0) {
    throw new AppError('VALIDATION_FAILED', 'Khung giờ này không đặt được.', { fields });
  }
  if (excludeMeetingId) await requireOwnMeeting(db, user, excludeMeetingId);

  const needs = await countFreeDevices(db, query);

  const largeEnough = selectOpenRooms(db).where('r.capacity', '>=', attendees);
  const rooms = await largeEnough
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('room_bookings as b')
            .select('b.id')
            .whereRef('b.room_id', '=', 'r.id')
            .where('b.status', 'in', [sql.lit('CONFIRMED'), sql.lit('CHECKED_IN')])
            .where(overlaps(startAt, endAt))
            .$if(excludeMeetingId !== undefined, (own) =>
              own.where('b.meeting_id', '<>', excludeMeetingId!),
            ),
        ),
      ),
    )
    .execute();
  if (rooms.length > 0) {
    const ranked = rankRooms(rooms, needs);
    return { rooms: ranked, noneBecause: ranked.length > 0 ? null : 'NO_EQUIPMENT' };
  }
  const anyLargeEnough = await largeEnough.limit(1).executeTakeFirst();
  return { rooms: [], noneBecause: anyLargeEnough ? 'BUSY' : 'TOO_SMALL' };
}

/** Counts the movable devices of each requested type that nobody holds at that time. */
async function countFreeDevices(
  db: Queryable,
  { startAt, endAt, excludeMeetingId, equipment }: AvailabilityQuery,
): Promise<Need[]> {
  if (equipment.length === 0) return [];
  const types = await db
    .selectFrom('equipment_types as t')
    .leftJoin('equipment as e', (join) =>
      join
        .onRef('e.equipment_type_id', '=', 't.id')
        .on('e.fixed_room_id', 'is', null)
        .on('e.status', '=', 'ACTIVE')
        .on((eb) =>
          eb.not(
            eb.exists(
              eb
                .selectFrom('equipment_bookings as b')
                .select('b.id')
                .whereRef('b.equipment_id', '=', 'e.id')
                .where('b.status', '=', sql.lit('RESERVED'))
                .where(overlaps(startAt, endAt))
                .$if(excludeMeetingId !== undefined, (own) =>
                  own.where('b.meeting_id', '<>', excludeMeetingId!),
                ),
            ),
          ),
        ),
    )
    .select((eb) => ['t.id', 't.name', eb.cast<number>(eb.fn.count('e.id'), 'integer').as('free')])
    .where(
      't.id',
      'in',
      equipment.map(({ typeId }) => typeId),
    )
    .groupBy('t.id')
    .execute();
  return equipment.map(({ typeId, count }) => {
    const type = types.find(({ id }) => id === typeId);
    if (!type) {
      throw new AppError('VALIDATION_FAILED', 'Không tìm thấy loại thiết bị.', {
        fields: [{ path: 'equipment', reason: 'unknown' }],
      });
    }
    return { type: type.name, count, free: type.free };
  });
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
