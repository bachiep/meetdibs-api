import { sql } from 'kysely';
import type { Queryable } from '../platform/database/database.js';

type NoticeType =
  | 'MEETING_INVITED'
  | 'MEETING_UNINVITED'
  | 'MEETING_MOVED'
  | 'MEETING_CHANGED_BY_ADMIN'
  | 'MEETING_CANCELLED'
  | 'MEETING_CANCELLED_BY_ADMIN'
  | 'ORGANIZER_ASSIGNED'
  | 'ORGANIZER_REMOVED'
  | 'ROOM_RELEASED';
type ResourceNoticeType = 'ROOM_IN_MAINTENANCE' | 'DEVICE_IN_MAINTENANCE';

/** Someone who moves a meeting often moves it again at once: then only the last one is sent. */
const SETTLES_AFTER = 60_000;

interface Notice {
  type: NoticeType;
  meetingId: string;
  /** The version the change made. Whoever sends the notice drops it when a newer one exists. */
  version: number;
  now: Date;
  payload?: Record<string, unknown>;
}

/** Written with the change itself, and sent only once that is saved. Never the online link. */
export async function notify(trx: Queryable, userIds: string[], notice: Notice) {
  if (userIds.length === 0) return;
  const { type, meetingId, version, now, payload } = notice;
  const settles = type === 'MEETING_MOVED' || type === 'MEETING_CHANGED_BY_ADMIN';
  if (type === 'MEETING_INVITED' || type === 'MEETING_UNINVITED') {
    // A remove/reinvite cycle can leave multiple letters that match the final guest list.
    await trx
      .updateTable('notifications')
      .set({ status: 'CANCELLED' })
      .where('meeting_id', '=', meetingId)
      .where('user_id', 'in', userIds)
      .where('type', 'in', ['MEETING_INVITED', 'MEETING_UNINVITED', 'MEETING_MOVED'])
      .where('status', '=', 'PENDING')
      .execute();
  }
  let recipients = userIds;
  if (type === 'MEETING_MOVED') {
    // The invitation is composed from the latest meeting. Keep any longer transport backoff.
    const pending = await trx
      .updateTable('notifications')
      .set({
        scheduled_at: sql`greatest(scheduled_at, ${new Date(now.getTime() + SETTLES_AFTER)}::timestamptz)`,
      })
      .where('meeting_id', '=', meetingId)
      .where('user_id', 'in', userIds)
      .where('type', '=', 'MEETING_INVITED')
      .where('status', '=', 'PENDING')
      .returning('user_id')
      .execute();
    const invited = new Set(pending.map((row) => row.user_id));
    recipients = userIds.filter((id) => !invited.has(id));
    if (!recipients.length) return;
  }
  await trx
    .insertInto('notifications')
    .values(
      recipients.map((userId) => ({
        user_id: userId,
        meeting_id: meetingId,
        type,
        dedupe_key: [type, meetingId, version, userId].join(':'),
        payload: JSON.stringify({ version, ...payload }),
        scheduled_at: new Date(now.getTime() + (settles ? SETTLES_AFTER : 0)),
      })),
    )
    .execute();
}

interface DeclinedMeeting {
  id: string;
  version: number;
  organizer: { id: string };
}

/** For somebody who had said yes: the organizer counts on them. Waits, in case they go back on it. */
export async function notifyOfDecline(
  trx: Queryable,
  now: Date,
  { id, version, organizer }: DeclinedMeeting,
  guestId: string,
) {
  await trx
    .insertInto('notifications')
    .values({
      user_id: organizer.id,
      meeting_id: id,
      type: 'GUEST_DECLINED',
      dedupe_key: ['GUEST_DECLINED', id, guestId, now.toISOString()].join(':'),
      payload: JSON.stringify({ version, actorId: guestId }),
      scheduled_at: new Date(now.getTime() + SETTLES_AFTER),
    })
    .execute();
}

export async function dropDeclineNotice(trx: Queryable, meetingId: string, guestId: string) {
  await trx
    .updateTable('notifications')
    .set({ status: 'CANCELLED' })
    .where('meeting_id', '=', meetingId)
    .where('type', '=', 'GUEST_DECLINED')
    .where('status', '=', 'PENDING')
    .where(sql`payload ->> 'actorId'`, '=', guestId)
    .execute();
}

/** One notice for each organizer, however many of their meetings are in the way. */
export async function notifyOfMaintenance(
  trx: Queryable,
  now: Date,
  organizerIds: string[],
  type: ResourceNoticeType,
  resourceId: string,
) {
  if (organizerIds.length === 0) return;
  await trx
    .insertInto('notifications')
    .values(
      organizerIds.map((userId) => ({
        user_id: userId,
        type,
        dedupe_key: [type, resourceId, now.toISOString(), userId].join(':'),
        payload: JSON.stringify({ resourceId }),
        scheduled_at: new Date(now.getTime() + SETTLES_AFTER),
      })),
    )
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

/** Everyone invited who has not declined, except the person who makes the change. */
export async function guestsToTell(trx: Queryable, meetingId: string, actorId: string) {
  const guests = await trx
    .selectFrom('meeting_participants')
    .select('user_id')
    .where('meeting_id', '=', meetingId)
    .where('response', '<>', 'DECLINED')
    .where('user_id', '<>', actorId)
    .orderBy('user_id')
    .execute();
  return guests.map(({ user_id }) => user_id);
}
