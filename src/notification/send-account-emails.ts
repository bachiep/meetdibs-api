import type { Database } from '../platform/database/database.js';
import type { AccountComposers } from './composers.js';
import type { Mailer } from './mailer.js';
import { afterFailure } from './retry.js';
import type { Outcome } from './send-notices.js';

/** The same as `sendNextNotice`, for the emails that belong to no company. */
export const sendNextAccountEmail = (
  platform: Database,
  composers: AccountComposers,
  mailer: Mailer,
  now: Date,
): Promise<Outcome> =>
  platform.transaction().execute(async (trx) => {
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

    const save = (values: object) =>
      trx.updateTable('account_emails').set(values).where('id', '=', row.id).execute();
    try {
      const letter = await composers.get(row.type)(trx, row, now);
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
