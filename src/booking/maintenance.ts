import { sql } from 'kysely';
import type { Queryable } from '../platform/database/database.js';

export type Resource = { roomId: string } | { deviceId: string };

/** Every meeting that has not ended and was counting on this room or device. */
export const meetingsCountingOn = (db: Queryable, now: Date, resource: Resource) =>
  db
    .selectFrom('room_bookings as b')
    .innerJoin('meetings as m', 'm.id', 'b.meeting_id')
    .innerJoin('rooms as r', 'r.id', 'b.room_id')
    .select([
      'm.title',
      'm.organizer_id as organizerId',
      'b.start_at as startAt',
      'b.end_at as endAt',
      'r.name as room',
    ])
    .where('b.status', 'in', ['CONFIRMED', 'CHECKED_IN'])
    .where('b.end_at', '>', now)
    .where(
      'roomId' in resource
        ? sql<boolean>`b.room_id = ${resource.roomId}`
        : // Built-in devices are never booked: whoever booked the room counts on them (BR-28).
          sql<boolean>`(b.room_id = (SELECT fixed_room_id FROM equipment WHERE id = ${resource.deviceId})
            OR EXISTS (SELECT 1 FROM equipment_bookings d
              WHERE d.meeting_id = m.id AND d.equipment_id = ${resource.deviceId}
                AND d.status = 'RESERVED'))`,
    )
    .orderBy('b.start_at')
    .orderBy('b.id');
