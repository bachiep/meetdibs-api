import { createHash } from 'node:crypto';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import { companyUnavailable, type PersonStatus } from '../identity/companies.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Config } from '../platform/config.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { requireBookingTime, Time } from './booking-time.js';
import {
  equipmentNeeds,
  nameTypes,
  selectFreeDevices,
  type EquipmentNeed,
  type Period,
} from './free-devices.js';
import { readMeeting, type Meeting } from './meetings.js';

/** Any https address, but not one that hides its real host behind a user name. */
function isMeetingUrl(text: string) {
  if (!/^https:\/\/[^\p{C}\p{Z}]+$/u.test(text) || !URL.canParse(text)) return false;
  const { username, password } = new URL(text);
  return username === '' && password === '';
}

const optionalText = (text: string | null | undefined) => text || null;

export const NewMeeting = z.strictObject({
  /** Made by the caller for each new meeting, and sent again unchanged when it retries. */
  requestKey: z.uuid(),
  roomId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullish().transform(optionalText),
  startAt: Time,
  endAt: Time,
  expectedAttendees: z.int().min(1).max(1000),
  meetingUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((text) => text === '' || isMeetingUrl(text))
    .nullish()
    .transform(optionalText),
  /** Movable devices to bring, beside what the room has. */
  equipment: equipmentNeeds(
    z.strictObject({ typeId: z.uuid().toLowerCase(), count: z.int().min(1).max(100) }),
  ).default([]),
});
export type NewMeeting = z.infer<typeof NewMeeting>;

type Limits = Pick<Config, 'bookingDaysAhead' | 'bookingMaxUpcoming'>;

/**
 * The only way a meeting is created. Every flow locks in the same order: the person, the meeting,
 * the room, the equipment types, the devices.
 */
export const bookMeeting = (
  db: Database,
  limits: Limits,
  now: Date,
  user: CurrentUser,
  { requestKey, ...request }: NewMeeting,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    await lockActiveUser(trx, user.id);

    // Before any other check: a retry must get its meeting even if it could not be booked now.
    // After the lock: the first attempt may still have been running.
    const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const earlier = await trx
      .selectFrom('meetings')
      .select(['id', 'request_hash'])
      .where('organizer_id', '=', user.id)
      .where('request_key', '=', requestKey)
      .executeTakeFirst();
    if (earlier && earlier.request_hash !== requestHash) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 'Yêu cầu này đã tạo một cuộc họp khác.', {
        meetingId: earlier.id,
      });
    }
    if (earlier) return readMeeting(trx, now, user, earlier.id);

    const { roomId, startAt, endAt, expectedAttendees } = request;
    requireBookingTime({ startAt, endAt, now, daysAhead: limits.bookingDaysAhead });
    if (!user.roles.includes('ADMIN')) {
      await requireFewUpcoming(trx, now, user.id, limits.bookingMaxUpcoming);
    }
    const { id } = await trx
      .insertInto('meetings')
      .values({
        organizer_id: user.id,
        title: request.title,
        description: request.description,
        expected_attendees: expectedAttendees,
        start_at: startAt,
        end_at: endAt,
        meeting_url: request.meetingUrl,
        request_key: requestKey,
        request_hash: requestHash,
      })
      .returning('id')
      .executeTakeFirstOrThrow();
    await lockSuitableRoom(trx, roomId, expectedAttendees);
    await trx
      .insertInto('room_bookings')
      .values({ meeting_id: id, room_id: roomId, start_at: startAt, end_at: endAt })
      .execute()
      .catch(refuseBookedRoom);
    await holdDevices(trx, id, request, request.equipment);
    return readMeeting(trx, now, user, id);
  });

/** Makes one person's requests wait for each other, so that their meetings are counted right. */
async function lockActiveUser(trx: Queryable, id: string) {
  const user = await trx
    .selectFrom('users')
    .select((eb) => eb.ref('status').$castTo<PersonStatus>().as('status'))
    .where('id', '=', id)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow();
  if (user.status !== 'ACTIVE') throw companyUnavailable(`PERSON_${user.status}`);
}

async function requireFewUpcoming(trx: Queryable, now: Date, organizerId: string, limit: number) {
  const { upcoming } = await trx
    .selectFrom('meetings')
    .select((eb) => eb.cast<number>(eb.fn.countAll(), 'integer').as('upcoming'))
    .where('organizer_id', '=', organizerId)
    .where('status', '=', 'SCHEDULED')
    .where('start_at', '>', now)
    .executeTakeFirstOrThrow();
  if (upcoming < limit) return;
  throw new AppError(
    'BOOKING_LIMIT_REACHED',
    `Bạn đã có ${upcoming} cuộc họp sắp tới, tối đa là ${limit}.`,
    { limit },
  );
}

async function lockSuitableRoom(trx: Queryable, id: string, attendees: number) {
  const room = await trx
    .selectFrom('rooms')
    .select(['status', 'capacity'])
    .where('id', '=', id)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!room) throw new AppError('NOT_FOUND', 'Không tìm thấy phòng.');
  if (room.status !== 'ACTIVE') {
    throw new AppError('ROOM_UNAVAILABLE', 'Phòng này đang không nhận đặt.', { reason: 'CLOSED' });
  }
  if (attendees > room.capacity) {
    throw new AppError('CAPACITY_EXCEEDED', `Phòng này chỉ có ${room.capacity} chỗ.`, {
      capacity: room.capacity,
    });
  }
}

// Left to the database: it refuses an overlap even when some other code forgets to lock the room.
function refuseBookedRoom(error: unknown): never {
  if (error instanceof DatabaseError && error.constraint === 'room_bookings_no_overlap') {
    throw new AppError('ROOM_UNAVAILABLE', 'Phòng vừa có người đặt trong khung giờ này.', {
      reason: 'BOOKED',
    });
  }
  throw error;
}

/** Holds a free device for each one asked, or says which types do not have enough. */
async function holdDevices(
  trx: Queryable,
  meetingId: string,
  period: Period,
  equipment: EquipmentNeed[],
) {
  if (equipment.length === 0) return;
  const typeIds = equipment.map(({ typeId }) => typeId);
  // People who want the same type wait here, so each of them sees what the one before took.
  const types = await trx
    .selectFrom('equipment_types')
    .select(['id', 'name'])
    .where('id', 'in', typeIds)
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
  const needs = nameTypes(equipment, types);
  // All the free ones, not only as many as needed: one of them may be going to maintenance.
  const free = await selectFreeDevices(trx, period)
    .select(['e.id', 'e.equipment_type_id'])
    .where('e.equipment_type_id', 'in', typeIds)
    .orderBy('e.id')
    .forNoKeyUpdate()
    .execute();
  const split = needs.map(({ type, count }) => ({
    type,
    count,
    devices: free.filter((device) => device.equipment_type_id === type.id),
  }));
  const missing = split
    .filter(({ count, devices }) => devices.length < count)
    .map(({ type, count, devices }) => ({
      typeId: type.id,
      type: type.name,
      asked: count,
      free: devices.length,
    }));
  if (missing.length > 0) {
    const left = missing.map((item) => `${item.type} còn ${item.free}`).join(', ');
    throw new AppError('EQUIPMENT_UNAVAILABLE', `Không đủ thiết bị trong khung giờ này: ${left}.`, {
      missing,
    });
  }
  await trx
    .insertInto('equipment_bookings')
    .values(
      split.flatMap(({ count, devices }) =>
        devices.slice(0, count).map(({ id }) => ({
          meeting_id: meetingId,
          equipment_id: id,
          start_at: period.startAt,
          end_at: period.endAt,
        })),
      ),
    )
    .execute();
}
