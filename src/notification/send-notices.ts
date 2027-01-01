import type { Database } from '../platform/database/database.js';
import type { Composers } from './composers.js';
import type { Mailer } from './mailer.js';
import { afterFailure } from './retry.js';

export type Outcome = 'NOTHING_LEFT' | 'SENT' | 'DROPPED' | 'NOT_TAKEN';

/**
 * Sends the notice that has waited longest in one company. Its row stays locked meanwhile, so that
 * nobody else sends it too. Stopping right after the service took it means it is sent once more:
 * better than never.
 */
export const sendNextNotice = (
  db: Database,
  composers: Composers,
  mailer: Mailer,
  now: Date,
): Promise<Outcome> =>
  db.transaction().execute(async (trx) => {
    const row = await trx
      .selectFrom('notifications as n')
      .innerJoin('users as u', 'u.id', 'n.user_id')
      .select([
        'n.id',
        'n.company_id as companyId',
        'n.user_id as userId',
        'n.meeting_id as meetingId',
        'n.type',
        'n.payload',
        'n.attempts',
        'u.email',
        'u.status as personStatus',
      ])
      .where('n.status', '=', 'PENDING')
      .where('n.scheduled_at', '<=', now)
      .orderBy('n.scheduled_at')
      .orderBy('n.id')
      .limit(1)
      .forUpdate('n')
      .skipLocked()
      .executeTakeFirst();
    if (!row) return 'NOTHING_LEFT';

    const save = (values: object) =>
      trx.updateTable('notifications').set(values).where('id', '=', row.id).execute();
    try {
      const letter =
        row.personStatus === 'ACTIVE' ? await composers.get(row.type)(trx, row, now) : undefined;
      if (!letter) {
        await save({ status: 'CANCELLED' });
        return 'DROPPED';
      }
      await mailer.send({ id: row.id, to: row.email, letter });
    } catch (error) {
      await save(afterFailure(row.attempts + 1, now, error));
      return 'NOT_TAKEN';
    }
    await save({ status: 'SENT', sent_at: now, last_error: null });
    return 'SENT';
  });

/** Without a mail service nothing waits: old news must not go out the day one is set up. */
export async function dropNotices(db: Database, now: Date): Promise<number> {
  const result = await db
    .updateTable('notifications')
    .set({ status: 'CANCELLED', last_error: 'NO_MAIL_SERVICE' })
    .where('status', '=', 'PENDING')
    .where('scheduled_at', '<=', now)
    .executeTakeFirstOrThrow();
  return Number(result.numUpdatedRows);
}
