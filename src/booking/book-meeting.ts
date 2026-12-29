import { createHash } from 'node:crypto';
import { DatabaseError } from 'pg';
import { z } from 'zod';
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
import { meetingState, MeetingState, type MeetingFacts } from './meeting-state.js';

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

export const Meeting = z.strictObject({
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  expectedAttendees: z.int(),
  state: MeetingState,
  room: z.strictObject({ id: z.uuid(), name: z.string(), location: z.string().nullable() }),
  organizer: z.strictObject({ id: z.uuid(), fullName: z.string() }),
  equipment: z.array(z.strictObject({ type: z.string(), assetCode: z.string(), name: z.string() })),
  meetingUrl: z.string().nullable(),
  version: z.int(),
  /** Null for someone who was not invited, such as the organizer. */
  myResponse: z.enum(['PENDING', 'ACCEPTED', 'DECLINED']).nullable(),
});
export type Meeting = z.infer<typeof Meeting>;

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
    .select('id')
    .where('id', '=', id)
    .where('status', '=', 'ACTIVE')
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!user) throw new AppError('UNAUTHENTICATED', 'Tài khoản này không còn hoạt động.');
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

async function readMeeting(
  db: Queryable,
  now: Date,
  viewer: CurrentUser,
  id: string,
): Promise<Meeting> {
  const meeting = await db
    .selectFrom('meetings as m')
    .innerJoin('room_bookings as b', 'b.meeting_id', 'm.id')
    .innerJoin('rooms as r', 'r.id', 'b.room_id')
    .innerJoin('users as u', 'u.id', 'm.organizer_id')
    .leftJoin('meeting_participants as p', (join) =>
      join.onRef('p.meeting_id', '=', 'm.id').on('p.user_id', '=', viewer.id),
    )
    .select((eb) => [
      'm.id',
      'm.title',
      'm.description',
      'm.start_at',
      'm.end_at',
      'm.expected_attendees',
      'm.meeting_url',
      'm.version',
      eb.ref('m.status').$castTo<MeetingFacts['status']>().as('status'),
      eb.ref('b.status').$castTo<MeetingFacts['bookingStatus']>().as('booking_status'),
      'r.id as room_id',
      'r.name as room_name',
      'r.location as room_location',
      'u.id as organizer_id',
      'u.full_name as organizer_name',
      eb.ref('p.response').$castTo<Meeting['myResponse']>().as('my_response'),
    ])
    .where('m.id', '=', id)
    .executeTakeFirstOrThrow();
  const equipment = await db
    .selectFrom('equipment_bookings as b')
    .innerJoin('equipment as e', 'e.id', 'b.equipment_id')
    .innerJoin('equipment_types as t', 't.id', 'e.equipment_type_id')
    .select(['t.name as type', 'e.asset_code as assetCode', 'e.name'])
    .where('b.meeting_id', '=', id)
    .where('b.status', '=', 'RESERVED')
    .orderBy('t.name')
    .orderBy('e.asset_code')
    .execute();
  const { start_at: startAt, end_at: endAt } = meeting;
  return {
    id: meeting.id,
    title: meeting.title,
    description: meeting.description,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    expectedAttendees: meeting.expected_attendees,
    state: meetingState(
      { status: meeting.status, bookingStatus: meeting.booking_status, startAt, endAt },
      now,
    ),
    room: { id: meeting.room_id, name: meeting.room_name, location: meeting.room_location },
    organizer: { id: meeting.organizer_id, fullName: meeting.organizer_name },
    equipment,
    meetingUrl: meeting.meeting_url,
    version: meeting.version,
    myResponse: meeting.my_response,
  };
}
