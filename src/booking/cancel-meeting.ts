import { sql } from 'kysely';
import { z } from 'zod';
import { recordAudit } from '../identity/audit-log.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { lockOwnMeeting, wrongState } from './change-meeting.js';
import { readMeeting, type Meeting } from './meetings.js';
import type { Moment } from './moment.js';
import { guestsToTell, notify } from './notify.js';
import { releaseDevices } from './reserve.js';

export const Cancellation = z.strictObject({
  reasonId: z.uuid(),
  note: z
    .string()
    .trim()
    .max(500)
    .nullable()
    .transform((text) => text || null)
    .default(null),
});
export type Cancellation = z.infer<typeof Cancellation>;

export const CancelReasons = z.strictObject({
  items: z.array(z.strictObject({ id: z.uuid(), name: z.string() })),
});

export const listCancelReasons = async (db: Queryable): Promise<z.infer<typeof CancelReasons>> => ({
  items: await db
    .selectFrom('cancel_reasons')
    .select(['id', 'name'])
    .where('status', '=', 'ACTIVE')
    .orderBy(sql`code = 'OTHER'`)
    .orderBy('id')
    .execute(),
});

/** Needs no version: whoever wants it gone wants every version gone. Asked again, it changes nothing. */
export const cancelMeeting = (
  db: Database,
  moment: Moment,
  user: CurrentUser,
  id: string,
  { reasonId, note }: Cancellation,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    const { now } = moment;
    const old = await lockOwnMeeting(trx, moment, user, id);
    if (old.state === 'CANCELLED') return old;
    if (old.state !== 'UPCOMING' && old.state !== 'AWAITING_CHECK_IN') {
      throw wrongState(old, 'Cuộc họp này không còn hủy được.');
    }
    const reason = await trx
      .selectFrom('cancel_reasons')
      .select('name')
      .where('id', '=', reasonId)
      .where('status', '=', 'ACTIVE')
      .executeTakeFirst();
    if (!reason) {
      throw new AppError('VALIDATION_FAILED', 'Không tìm thấy lý do hủy.', {
        fields: [{ path: 'reasonId', reason: 'unknown' }],
      });
    }

    const version = old.version + 1;
    await trx
      .updateTable('meetings')
      .set({
        status: 'CANCELLED',
        cancel_reason_id: reasonId,
        cancelled_by: user.id,
        cancelled_at: now,
        cancel_note: note,
        version,
        updated_at: now,
      })
      .where('id', '=', id)
      .execute();
    await trx
      .updateTable('room_bookings')
      .set({ status: 'CANCELLED', released_at: now, updated_at: now })
      .where('meeting_id', '=', id)
      .execute();
    await releaseDevices(trx, id);

    const notice = { meetingId: id, version, now };
    const why = { reason: reason.name, note };
    await notify(trx, await guestsToTell(trx, id, user.id), {
      ...notice,
      type: 'MEETING_CANCELLED',
      payload: why,
    });
    if (old.organizer.id !== user.id) {
      await notify(trx, [old.organizer.id], {
        ...notice,
        type: 'MEETING_CANCELLED_BY_ADMIN',
        payload: { actorId: user.id, ...why },
      });
      await recordAudit(trx, {
        actorId: user.id,
        action: 'MEETING_CANCELLED',
        targetType: 'MEETING',
        targetId: id,
        details: { reasonId },
      });
    }
    return readMeeting(trx, moment, user, id);
  });
