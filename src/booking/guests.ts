import { sql } from 'kysely';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { notify } from './notify.js';

export const InviteeIds = z
  .array(z.uuid().toLowerCase())
  .max(100)
  .refine((ids) => new Set(ids).size === ids.length);

interface MeetingToJoin {
  id: string;
  organizerId: string;
  /** The version in which these people are invited. */
  version: number;
  now: Date;
}

/**
 * Invites people and says how many are asked now: who declined is asked again, who has not is left
 * alone. The caller holds the lock of the meeting, and checks the seats afterwards.
 */
export async function inviteGuests(
  trx: Queryable,
  { id, organizerId, version, now }: MeetingToJoin,
  inviteeIds: string[],
): Promise<number> {
  if (inviteeIds.length === 0) return 0;
  const people = await trx
    .selectFrom('users')
    .select(['id', 'status'])
    .where('id', 'in', inviteeIds)
    .execute();
  const problem = (inviteeId: string) => {
    if (inviteeId === organizerId) return 'ORGANIZER';
    const person = people.find((found) => found.id === inviteeId);
    if (!person) return 'unknown';
    return person.status === 'ACTIVE' ? undefined : 'NOT_ACTIVE';
  };
  const fields = inviteeIds.flatMap((inviteeId, index) => {
    const reason = problem(inviteeId);
    return reason ? [{ path: `inviteeIds.${index}`, reason }] : [];
  });
  if (fields.length > 0) {
    throw new AppError('VALIDATION_FAILED', 'Có người không mời được.', { fields });
  }
  const asked = await trx
    .insertInto('meeting_participants')
    .values(inviteeIds.map((userId) => ({ meeting_id: id, user_id: userId, invited_at: now })))
    .onConflict((conflict) =>
      conflict
        .columns(['meeting_id', 'user_id'])
        .doUpdateSet({ response: 'PENDING', responded_at: null, invited_at: now })
        .where('meeting_participants.response', '=', 'DECLINED'),
    )
    .returning('user_id')
    .execute();
  await notify(
    trx,
    asked.map(({ user_id }) => user_id),
    { type: 'MEETING_INVITED', meetingId: id, version, now },
  );
  return asked.length;
}

export const Guest = z.strictObject({
  id: z.uuid(),
  fullName: z.string(),
  response: z.enum(['PENDING', 'ACCEPTED', 'DECLINED']),
  /** Has another meeting at that time. Null unless the viewer plans this meeting. */
  isBusy: z.boolean().nullable(),
});
export type Guest = z.infer<typeof Guest>;

/** Everyone invited, by name. */
export function listGuests(db: Queryable, meetingId: string, showsBusy: boolean): Promise<Guest[]> {
  const isBusy = sql<boolean | null>`EXISTS (
    SELECT 1 FROM meetings o JOIN room_bookings b ON b.meeting_id = o.id
    WHERE o.id <> m.id AND b.status IN ('CONFIRMED', 'CHECKED_IN')
      AND o.start_at < m.end_at AND o.end_at > m.start_at
      AND (o.organizer_id = p.user_id OR EXISTS (
        SELECT 1 FROM meeting_participants q
        WHERE q.meeting_id = o.id AND q.user_id = p.user_id AND q.response <> 'DECLINED')))`;
  return db
    .selectFrom('meeting_participants as p')
    .innerJoin('users as u', 'u.id', 'p.user_id')
    .innerJoin('meetings as m', 'm.id', 'p.meeting_id')
    .select((eb) => [
      'u.id',
      'u.full_name as fullName',
      eb.ref('p.response').$castTo<Guest['response']>().as('response'),
      (showsBusy ? isBusy : sql<boolean | null>`NULL::boolean`).as('isBusy'),
    ])
    .where('p.meeting_id', '=', meetingId)
    .orderBy('u.full_name')
    .orderBy('u.id')
    .execute();
}
