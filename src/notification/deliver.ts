import { sql, type Transaction } from 'kysely';
import type { Database } from '../platform/database/database.js';
import type { DB } from '../platform/database/schema.js';
import type { Letter } from './letter.js';
import type { Mailer } from './mailer.js';
import { afterFailure } from './retry.js';

export type Outcome = 'NOTHING_LEFT' | 'SENT' | 'DROPPED' | 'NOT_TAKEN';

interface Waiting {
  id: string;
  email: string;
  attempts: number;
}

/** The row stays locked while the mail service answers, which may take longer than other work. */
export const whileSending = (
  db: Database,
  send: (trx: Transaction<DB>) => Promise<Outcome>,
): Promise<Outcome> =>
  db.transaction().execute(async (trx) => {
    await sql`SET LOCAL idle_in_transaction_session_timeout = '60s'`.execute(trx);
    return send(trx);
  });

/**
 * Hands over one email whose row the caller has locked, so that nobody else sends it too. Stopping
 * right after the service took it means it is sent once more: better than never.
 */
export async function deliver(
  mailer: Mailer,
  row: Waiting,
  now: Date,
  compose: () => Promise<Letter | undefined>,
  save: (values: object) => Promise<unknown>,
): Promise<Outcome> {
  try {
    const letter = await compose();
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
}
