import type { Database } from '../platform/database/database.js';
import type { AccountComposers } from './composers.js';
import { deliver, whileSending, type Outcome } from './deliver.js';
import type { Mailer } from './mailer.js';

/** The same as `sendNextNotice`, for the emails that belong to no company. */
export const sendNextAccountEmail = (
  platform: Database,
  composers: AccountComposers,
  mailer: Mailer,
  now: Date,
): Promise<Outcome> =>
  whileSending(platform, async (trx) => {
    const row = await trx
      .selectFrom('account_emails as e')
      .innerJoin('accounts as a', 'a.id', 'e.account_id')
      .select([
        'e.id',
        'e.account_id as accountId',
        'e.type',
        'e.attempts',
        'e.created_at as createdAt',
        'a.email',
      ])
      .where('e.status', '=', 'PENDING')
      .where('e.scheduled_at', '<=', now)
      .orderBy('e.scheduled_at')
      .orderBy('e.id')
      .limit(1)
      .forUpdate('e')
      .skipLocked()
      .executeTakeFirst();
    if (!row) return 'NOTHING_LEFT';

    return deliver(
      mailer,
      row,
      now,
      () => composers.get(row.type)(trx, row, now),
      (values) => trx.updateTable('account_emails').set(values).where('id', '=', row.id).execute(),
    );
  });
