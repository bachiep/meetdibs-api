import { sql } from 'kysely';
import { z } from 'zod';
import { recordAudit } from '../identity/audit-log.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { isFinished, lockOwnMeeting, requireVersion, wrongState } from './change-meeting.js';
import { readMeeting, type Meeting } from './meetings.js';
import type { Moment } from './moment.js';
import { notify } from './notify.js';

export const NewOrganizer = z.strictObject({
  version: z.int().min(1),
  userId: z.uuid().toLowerCase(),
});
export type NewOrganizer = z.infer<typeof NewOrganizer>;

/** For administrators, when someone leaves. The limit of coming meetings does not count here. */
export const changeOrganizer = (
  db: Database,
  moment: Moment,
  admin: CurrentUser,
  id: string,
  { version, userId }: NewOrganizer,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    const { now } = moment;
    // The person before the meeting, like every other flow. Judged after it, so that a meeting that
    // does not exist is what is said first.
    const problem = await lockOrganizer(trx, userId);
    const old = await lockOwnMeeting(trx, moment, admin, id);
    requireVersion(old, version);
    if (isFinished(old)) throw wrongState(old, 'Cuộc họp này không còn sửa được.');
    if (old.organizer.id === userId) return old;
    if (problem) {
      throw new AppError('VALIDATION_FAILED', 'Người này không nhận cuộc họp được.', {
        fields: [{ path: 'userId', reason: problem }],
      });
    }

    await trx
      .deleteFrom('meeting_participants')
      .where('meeting_id', '=', id)
      .where('user_id', '=', userId)
      .execute();
    await trx
      .updateTable('meetings')
      .set({
        organizer_id: userId,
        // The key stays with the person who booked it, who may still be sending the request again.
        requested_by: sql<string>`coalesce(requested_by, organizer_id)`,
        version: version + 1,
        updated_at: now,
      })
      .where('id', '=', id)
      .execute();

    const notice = { meetingId: id, version: version + 1, now, payload: { actorId: admin.id } };
    const others = (person: string) => (person === admin.id ? [] : [person]);
    await notify(trx, others(old.organizer.id), { ...notice, type: 'ORGANIZER_REMOVED' });
    await notify(trx, others(userId), { ...notice, type: 'ORGANIZER_ASSIGNED' });
    await recordAudit(trx, {
      actorId: admin.id,
      action: 'MEETING_ORGANIZER_CHANGED',
      targetType: 'MEETING',
      targetId: id,
      details: { from: old.organizer.id, to: userId },
    });
    return readMeeting(trx, moment, admin, id);
  });

/** Locks the person and says why they cannot hold a meeting, if they cannot. */
async function lockOrganizer(trx: Queryable, id: string) {
  const person = await trx
    .selectFrom('users')
    .select('status')
    .where('id', '=', id)
    .forNoKeyUpdate()
    .executeTakeFirst();
  if (!person) return 'unknown';
  if (person.status !== 'ACTIVE') return 'NOT_ACTIVE';
  const role = await trx
    .selectFrom('user_roles as u')
    .innerJoin('roles as r', 'r.id', 'u.role_id')
    .select('r.code')
    .where('u.user_id', '=', id)
    .where('r.code', 'in', ['ORGANIZER', 'ADMIN'])
    .executeTakeFirst();
  return role ? undefined : 'CANNOT_BOOK';
}
