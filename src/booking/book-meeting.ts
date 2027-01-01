import { sql } from 'kysely';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { companyUnavailable, type PersonStatus } from '../identity/companies.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Config } from '../platform/config.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { requireBookingTime, Time } from './booking-time.js';
import { equipmentNeeds } from './free-devices.js';
import { InviteeIds, inviteGuests } from './guests.js';
import { readMeeting, type Meeting } from './meetings.js';
import type { Moment } from './moment.js';
import { holdDevices, lockRooms, refuseBookedRoom, requireOpen, requireSeats } from './reserve.js';
import { countPeople } from './upcoming.js';

/** Any https address, but not one that hides its real host behind a user name. */
function isMeetingUrl(text: string) {
  if (!/^https:\/\/[^\p{C}\p{Z}]+$/u.test(text) || !URL.canParse(text)) return false;
  const { username, password } = new URL(text);
  return username === '' && password === '';
}

const orNull = (text: string | null) => text || null;

export const NewMeeting = z.strictObject({
  /** Made by the caller for each new meeting, and sent again unchanged when it retries. */
  requestKey: z.uuid(),
  roomId: z.uuid().toLowerCase(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().transform(orNull).default(null),
  startAt: Time,
  endAt: Time,
  expectedAttendees: z.int().min(1).max(1000),
  meetingUrl: z
    .string()
    .trim()
    .max(2048)
    .refine((text) => text === '' || isMeetingUrl(text))
    .nullable()
    .transform(orNull)
    .default(null),
  /** Movable devices to bring, beside what the room has. */
  equipment: equipmentNeeds(
    z.strictObject({ typeId: z.uuid().toLowerCase(), count: z.int().min(1).max(100) }),
  ).default([]),
  inviteeIds: InviteeIds.default([]),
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
  moment: Moment,
  user: CurrentUser,
  { requestKey, ...request }: NewMeeting,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    const { now } = moment;
    await lockActiveUser(trx, user.id);

    // Before any other check: a retry must get its meeting even if it could not be booked now.
    // After the lock: the first attempt may still have been running.
    const requestHash = createHash('sha256').update(JSON.stringify(request)).digest('hex');
    const earlier = await trx
      .selectFrom('meetings')
      .select(['id', 'request_hash', 'organizer_id'])
      .where('request_key', '=', requestKey)
      .where(sql`coalesce(requested_by, organizer_id)`, '=', user.id)
      .forNoKeyUpdate() // an administrator may be giving it to somebody else
      .executeTakeFirst();
    // Nothing about the meeting: this person may no longer see it.
    if (earlier && earlier.organizer_id !== user.id) {
      throw new AppError(
        'BOOKING_ALREADY_TRANSFERRED',
        'Yêu cầu này đã tạo một cuộc họp, hiện do người khác tổ chức.',
      );
    }
    if (earlier && earlier.request_hash !== requestHash) {
      throw new AppError('IDEMPOTENCY_CONFLICT', 'Yêu cầu này đã tạo một cuộc họp khác.', {
        meetingId: earlier.id,
      });
    }
    if (earlier) return readMeeting(trx, moment, user, earlier.id);

    const { roomId, startAt, endAt, expectedAttendees } = request;
    requireBookingTime({ startAt, endAt, now, daysAhead: limits.bookingDaysAhead });
    if (!user.roles.includes('ADMIN')) {
      await requireFewUpcoming(trx, now, user.id, limits.bookingMaxUpcoming);
    }
    const { id } = await trx
      .insertInto('meetings')
      .values({
        organizer_id: user.id,
        requested_by: user.id,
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
    const [room] = await lockRooms(trx, [roomId]);
    requireOpen(room!);
    const guests = { id, organizerId: user.id, version: 1, now };
    await inviteGuests(trx, guests, request.inviteeIds);
    requireSeats(room!, await countPeople(trx, id, expectedAttendees));
    await trx
      .insertInto('room_bookings')
      // The time to check in counts from `created_at`, so it follows the clock of the app (BR-21).
      .values({
        meeting_id: id,
        room_id: roomId,
        start_at: startAt,
        end_at: endAt,
        created_at: now,
      })
      .execute()
      .catch(refuseBookedRoom);
    await holdDevices(trx, id, request, request.equipment);
    return readMeeting(trx, moment, user, id);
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
