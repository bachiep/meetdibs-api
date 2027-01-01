import { sql } from 'kysely';
import { z } from 'zod';
import { recordAudit } from '../identity/audit-log.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Config } from '../platform/config.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { NewMeeting } from './book-meeting.js';
import { requireBookingTime } from './booking-time.js';
import type { EquipmentNeed } from './free-devices.js';
import type { MeetingState } from './meeting-state.js';
import { readMeeting, type Meeting } from './meetings.js';
import type { Moment } from './moment.js';
import { guestsToTell, notify } from './notify.js';
import {
  holdDevices,
  lockRooms,
  refuseBookedRoom,
  releaseDevices,
  requireOpen,
  requireSeats,
} from './reserve.js';
import { attendees } from './upcoming.js';

const { title, description, startAt, endAt, roomId, expectedAttendees, meetingUrl, equipment } =
  NewMeeting.shape;

/** Only what is sent changes. `equipment` is the whole list of devices to bring. */
export const MeetingChanges = z.strictObject({
  /** The version the person was looking at. */
  version: z.int().min(1),
  title: title.optional(),
  description: description.unwrap().optional(),
  meetingUrl: meetingUrl.unwrap().optional(),
  startAt: startAt.optional(),
  endAt: endAt.optional(),
  roomId: roomId.toLowerCase().optional(),
  expectedAttendees: expectedAttendees.optional(),
  equipment: equipment.unwrap().optional(),
});
export type MeetingChanges = z.infer<typeof MeetingChanges>;

const FINISHED: MeetingState[] = ['CANCELLED', 'NO_SHOW', 'ENDED'];
export const isFinished = ({ state }: Meeting) => FINISHED.includes(state);

/** Locks a meeting for a change by its organizer or an administrator, then reads it. */
export async function lockOwnMeeting(
  trx: Queryable,
  moment: Moment,
  user: CurrentUser,
  id: string,
): Promise<Meeting> {
  // In two steps: read together with the lock, the booking could be older than the meeting.
  await trx.selectFrom('meetings').select('id').where('id', '=', id).forNoKeyUpdate().execute();
  const meeting = await readMeeting(trx, moment, user, id);
  if (meeting.organizer.id !== user.id && !user.roles.includes('ADMIN')) {
    throw new AppError('FORBIDDEN', 'Chỉ người tổ chức mới làm được việc này.');
  }
  return meeting;
}

export function requireVersion(meeting: Meeting, version: number) {
  if (meeting.version === version) return;
  throw new AppError('MEETING_CHANGED', 'Cuộc họp vừa được người khác sửa.', {
    version: meeting.version,
  });
}

export const wrongState = ({ state }: Meeting, message: string) =>
  new AppError('INVALID_STATE', message, { state });

export const changeMeeting = (
  db: Database,
  { bookingDaysAhead: daysAhead }: Pick<Config, 'bookingDaysAhead'>,
  moment: Moment,
  user: CurrentUser,
  id: string,
  { version, ...changes }: MeetingChanges,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    const { now } = moment;
    const old = await lockOwnMeeting(trx, moment, user, id);
    requireVersion(old, version);
    if (isFinished(old)) throw wrongState(old, 'Cuộc họp này không còn sửa được.');

    const period = {
      startAt: changes.startAt ?? new Date(old.startAt),
      endAt: changes.endAt ?? new Date(old.endAt),
    };
    const next = {
      title: changes.title ?? old.title,
      description: changes.description === undefined ? old.description : changes.description,
      meetingUrl: changes.meetingUrl === undefined ? old.meetingUrl : changes.meetingUrl,
      startAt: period.startAt.toISOString(),
      endAt: period.endAt.toISOString(),
      expectedAttendees: changes.expectedAttendees ?? old.expectedAttendees,
    };
    const held = countByType(old.equipment);
    const needs = changes.equipment ?? held;
    const isNew = {
      time: next.startAt !== old.startAt || next.endAt !== old.endAt,
      room: changes.roomId !== undefined && changes.roomId !== old.room.id,
      people: next.expectedAttendees !== old.expectedAttendees,
      equipment: !sameNeeds(needs, held),
    };
    const fields: string[] = [
      ...(Object.keys(next) as (keyof typeof next)[]).filter((key) => next[key] !== old[key]),
      ...(isNew.room ? ['roomId'] : []),
      ...(isNew.equipment ? ['equipment'] : []),
    ];
    if (fields.length === 0) return old;
    if (Object.values(isNew).includes(true) && old.state !== 'UPCOMING') {
      throw wrongState(old, 'Cuộc họp đã bắt đầu hoặc đã nhận phòng nên chỉ sửa được nội dung.');
    }
    if (isNew.time) requireBookingTime({ ...period, now, daysAhead });

    const moves = isNew.time || isNew.room;
    const roomIds = [changes.roomId ?? old.room.id, ...(isNew.room ? [old.room.id] : [])];
    const [room] = moves || isNew.people ? await lockRooms(trx, roomIds) : [];
    if (room && moves) requireOpen(room);
    if (room) requireSeats(room, await countPeople(trx, id, next.expectedAttendees));

    // The new time reaches the bookings through their foreign keys. They are let go first, or the
    // old room and the old devices would have to be free at the new time too.
    const own = isNew.time || isNew.equipment ? await releaseDevices(trx, id) : [];
    if (moves) {
      await trx
        .updateTable('room_bookings')
        .set({ status: 'CANCELLED', released_at: now })
        .where('meeting_id', '=', id)
        .execute();
    }
    await trx
      .updateTable('meetings')
      .set({
        title: next.title,
        description: next.description,
        meeting_url: next.meetingUrl,
        start_at: period.startAt,
        end_at: period.endAt,
        expected_attendees: next.expectedAttendees,
        version: version + 1,
        updated_at: now,
      })
      .where('id', '=', id)
      .execute();
    if (room && moves) {
      await trx
        .updateTable('room_bookings')
        // `created_at` is when the room was taken: the time to check in counts from it (BR-21).
        .set({
          room_id: room.id,
          status: 'CONFIRMED',
          released_at: null,
          created_at: now,
          updated_at: now,
        })
        .where('meeting_id', '=', id)
        .execute()
        .catch(refuseBookedRoom);
    }
    if (isNew.time || isNew.equipment) await holdDevices(trx, id, period, needs, own);

    if (isNew.time) await askAgain(trx, id);
    const moved = {
      from: {
        ...(isNew.time && { startAt: old.startAt, endAt: old.endAt }),
        ...(isNew.room && { room: old.room.name }),
      },
      to: {
        ...(isNew.time && { startAt: next.startAt, endAt: next.endAt }),
        ...(isNew.room && { room: room!.name }),
      },
    };
    const notice = { meetingId: id, version: version + 1, now };
    if (moves) {
      await notify(trx, await guestsToTell(trx, id, user.id), {
        ...notice,
        type: 'MEETING_MOVED',
        payload: moved,
      });
    }
    if (old.organizer.id !== user.id) {
      await notify(trx, [old.organizer.id], {
        ...notice,
        type: 'MEETING_CHANGED_BY_ADMIN',
        payload: { actorId: user.id, fields, ...(moves && moved) },
      });
      await recordAudit(trx, {
        actorId: user.id,
        action: 'MEETING_CHANGED',
        targetType: 'MEETING',
        targetId: id,
        details: { fields },
      });
    }
    return readMeeting(trx, moment, user, id);
  });

function countByType(equipment: Meeting['equipment']): EquipmentNeed[] {
  const counts = new Map<string, number>();
  for (const { typeId } of equipment) counts.set(typeId, (counts.get(typeId) ?? 0) + 1);
  return [...counts].map(([typeId, count]) => ({ typeId, count }));
}

const sameNeeds = (a: EquipmentNeed[], b: EquipmentNeed[]) =>
  a.length === b.length &&
  a.every(({ typeId, count }) => b.some((need) => need.typeId === typeId && need.count === count));

/** The number planned, or everyone who has not declined when that is more (BR-22). */
async function countPeople(trx: Queryable, id: string, expected: number) {
  const { total } = await trx
    .selectFrom('meetings as m')
    .select(attendees(sql`${expected}::integer`).as('total'))
    .where('m.id', '=', id)
    .executeTakeFirstOrThrow();
  return total;
}

/** They said yes to another hour. Who declined stays so, and keeps no seat (BR-13). */
async function askAgain(trx: Queryable, id: string) {
  await trx
    .updateTable('meeting_participants')
    .set({ response: 'PENDING', responded_at: null })
    .where('meeting_id', '=', id)
    .where('response', '=', 'ACCEPTED')
    .execute();
}
