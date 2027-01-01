import type { Database } from '../platform/database/database.js';
import type { Composers } from './composers.js';
import { deliver, whileSending, type Outcome } from './deliver.js';
import type { Mailer } from './mailer.js';

/** Sends the notice that has waited longest in one company. */
export const sendNextNotice = (
  db: Database,
  composers: Composers,
  mailer: Mailer,
  now: Date,
): Promise<Outcome> =>
  whileSending(db, async (trx) => {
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

    return deliver(
      mailer,
      row,
      now,
      async () =>
        row.personStatus === 'ACTIVE' ? composers.get(row.type)(trx, row, now) : undefined,
      (values) => trx.updateTable('notifications').set(values).where('id', '=', row.id).execute(),
    );
  });

/** Without a mail service nothing waits: old news must not go out the day one is set up. */
export async function dropWaiting(
  db: Database,
  table: 'notifications' | 'account_emails',
  now: Date,
) {
  await db
    .updateTable(table)
    .set({ status: 'CANCELLED', last_error: 'NO_MAIL_SERVICE' })
    .where('status', '=', 'PENDING')
    .where('scheduled_at', '<=', now)
    .execute();
}
