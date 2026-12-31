import type { Queryable } from '../platform/database/database.js';

type NoticeType =
  | 'MEETING_MOVED'
  | 'MEETING_CHANGED_BY_ADMIN'
  | 'MEETING_CANCELLED'
  | 'MEETING_CANCELLED_BY_ADMIN'
  | 'ORGANIZER_ASSIGNED'
  | 'ORGANIZER_REMOVED'
  | 'ROOM_RELEASED';

interface Notice {
  type: NoticeType;
  meetingId: string;
  /** The version the change made. Whoever sends the notice drops it when a newer one exists. */
  version: number;
  payload?: Record<string, unknown>;
}

/** Written with the change itself, and sent only once that is saved. Never the online link. */
export async function notify(trx: Queryable, userIds: string[], notice: Notice) {
  if (userIds.length === 0) return;
  const { type, meetingId, version, payload } = notice;
  await trx
    .insertInto('notifications')
    .values(
      userIds.map((userId) => ({
        user_id: userId,
        meeting_id: meetingId,
        type,
        dedupe_key: [type, meetingId, version, userId].join(':'),
        payload: JSON.stringify({ version, ...payload }),
      })),
    )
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
