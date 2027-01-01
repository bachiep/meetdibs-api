import type { Database, Queryable } from '../platform/database/database.js';
import { LONGEST } from './booking-time.js';
import { isReleasable } from './check-in-window.js';
import type { Moment } from './moment.js';
import { notify } from './notify.js';
import { releaseDevices } from './reserve.js';

/** Rooms that are still waiting for someone. `isReleasable` decides, this only narrows it down. */
const waiting = (db: Queryable, { now, runningSince, grace }: Moment) =>
  db
    .selectFrom('room_bookings as b')
    .select([
      'b.meeting_id as meetingId',
      'b.start_at as startAt',
      'b.end_at as endAt',
      'b.created_at as bookedAt',
    ])
    .where('b.status', '=', 'CONFIRMED')
    .where('b.start_at', '<=', now)
    // Older ones ended while the system was down, and are left alone for good.
    .where('b.start_at', '>=', new Date(runningSince.getTime() + grace - LONGEST));

/**
 * Gives back every room nobody checked in to in time, one meeting at a time, so that one that
 * fails does not hold up the others.
 */
export async function releaseRooms(db: Database, moment: Moment) {
  const found = await waiting(db, moment).orderBy('b.start_at').execute();
  let released = 0;
  const failures: { meetingId: string; error: unknown }[] = [];
  for (const { meetingId } of found.filter((held) => isReleasable(held, moment))) {
    try {
      if (await releaseRoom(db, moment, meetingId)) released++;
    } catch (error) {
      failures.push({ meetingId, error });
    }
  }
  return { released, failures };
}

const releaseRoom = (db: Database, moment: Moment, id: string) =>
  db.transaction().execute(async (trx) => {
    const { now } = moment;
    const meeting = await trx
      .selectFrom('meetings')
      .select(['organizer_id', 'version'])
      .where('id', '=', id)
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow();
    // Looked at again once it is locked: someone may have just come, moved it or cancelled it.
    const room = await waiting(trx, moment).where('b.meeting_id', '=', id).executeTakeFirst();
    if (!room || !isReleasable(room, moment)) return false;
    await trx
      .updateTable('room_bookings')
      .set({ status: 'NO_SHOW', released_at: now, updated_at: now })
      .where('meeting_id', '=', id)
      .execute();
    await releaseDevices(trx, id);
    await notify(trx, [meeting.organizer_id], {
      type: 'ROOM_RELEASED',
      meetingId: id,
      version: meeting.version,
      now,
      payload: { releasedAt: now },
    });
    return true;
  });
