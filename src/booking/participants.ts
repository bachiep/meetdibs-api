import type { Transaction } from 'kysely';
import { z } from 'zod';
import { recordAudit } from '../identity/audit-log.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Database, Queryable } from '../platform/database/database.js';
import type { DB } from '../platform/database/schema.js';
import { AppError } from '../platform/errors.js';
import { isFinished, lockMeeting, lockOwnMeeting, wrongState } from './change-meeting.js';
import { InviteeIds, inviteGuests } from './guests.js';
import { readMeeting, type Meeting } from './meetings.js';
import type { Moment } from './moment.js';
import { dropDeclineNotice, notify, notifyOfDecline } from './notify.js';
import { lockRooms, requireSeats } from './reserve.js';
import { countPeople } from './upcoming.js';

export const NewGuests = z.strictObject({ inviteeIds: InviteeIds.min(1) });
export type NewGuests = z.infer<typeof NewGuests>;
export const NewResponse = z.strictObject({ response: z.enum(['ACCEPTED', 'DECLINED']) });
export type NewResponse = z.infer<typeof NewResponse>;

export const inviteToMeeting = (
  db: Database,
  moment: Moment,
  user: CurrentUser,
  id: string,
  { inviteeIds }: NewGuests,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    const meeting = await lockOwnMeeting(trx, moment, user, id);
    requireNotOver(meeting);
    const asked = await inviteGuests(
      trx,
      { id, organizerId: meeting.organizer.id, version: meeting.version + 1, now: moment.now },
      inviteeIds,
    );
    if (asked === 0) return meeting;
    await requireSeatsForAll(trx, meeting);
    await saveNewVersion(trx, moment.now, user, meeting);
    return readMeeting(trx, moment, user, id);
  });

export const uninvite = (
  db: Database,
  moment: Moment,
  user: CurrentUser,
  id: string,
  guestId: string,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    const meeting = await lockOwnMeeting(trx, moment, user, id);
    requireNotOver(meeting);
    const guest = await trx
      .deleteFrom('meeting_participants')
      .where('meeting_id', '=', id)
      .where('user_id', '=', guestId)
      .returning('response')
      .executeTakeFirst();
    if (!guest) throw new AppError('NOT_FOUND', 'Người này không có trong danh sách mời.');
    const { now } = moment;
    if (guest.response !== 'DECLINED') {
      const notice = { meetingId: id, version: meeting.version + 1, now };
      await notify(trx, [guestId], { ...notice, type: 'MEETING_UNINVITED' });
    }
    await saveNewVersion(trx, now, user, meeting);
    return readMeeting(trx, moment, user, id);
  });

export const respond = (
  db: Database,
  moment: Moment,
  user: CurrentUser,
  id: string,
  { response }: NewResponse,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    const meeting = await lockMeeting(trx, moment, user, id);
    const { myResponse: old } = meeting;
    if (old === null) throw new AppError('NOT_FOUND', 'Bạn không được mời vào cuộc họp này.');
    requireNotOver(meeting);
    if (old === response) return meeting;
    const { now } = moment;
    await trx
      .updateTable('meeting_participants')
      .set({ response, responded_at: now })
      .where('meeting_id', '=', id)
      .where('user_id', '=', user.id)
      .execute();
    if (old === 'DECLINED') {
      await requireSeatsForAll(trx, meeting); // their seat may be taken by now
      await dropDeclineNotice(trx, id, user.id);
    }
    if (old === 'ACCEPTED') {
      await notifyOfDecline(trx, now, meeting, user.id);
    }
    return readMeeting(trx, moment, user, id);
  });

function requireNotOver(meeting: Meeting) {
  if (isFinished(meeting)) throw wrongState(meeting, 'Cuộc họp này đã kết thúc hoặc đã hủy.');
}

/** After the change, so that it counts who is really there. Locks the room after the meeting. */
async function requireSeatsForAll(trx: Queryable, { id, room, expectedAttendees }: Meeting) {
  const [locked] = await lockRooms(trx, [room.id]);
  requireSeats(locked!, await countPeople(trx, id, expectedAttendees));
}

/** The list of guests is a part of the meeting, and an administrator may change that of others. */
async function saveNewVersion(
  trx: Transaction<DB>,
  now: Date,
  user: CurrentUser,
  { id, version, organizer }: Meeting,
) {
  await trx
    .updateTable('meetings')
    .set({ version: version + 1, updated_at: now })
    .where('id', '=', id)
    .execute();
  if (organizer.id === user.id) return;
  const fields = ['participants'];
  await notify(trx, [organizer.id], {
    type: 'MEETING_CHANGED_BY_ADMIN',
    meetingId: id,
    version: version + 1,
    now,
    payload: { actorId: user.id, fields },
  });
  await recordAudit(trx, {
    actorId: user.id,
    action: 'MEETING_CHANGED',
    targetType: 'MEETING',
    targetId: id,
    details: { fields },
  });
}
