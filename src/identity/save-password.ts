import { sql, type Transaction } from 'kysely';
import type { DB } from '../platform/database/schema.js';
import { queueAccountEmail } from './account-emails.js';
import { recordAudit } from './audit-log.js';
import { deleteResetToken } from './reset-tokens.js';
import { deleteAccountSessions } from './sessions.js';

interface Change {
  accountId: string;
  passwordHash: string;
  now: Date;
  action: 'PASSWORD_RESET' | 'PASSWORD_CHANGED';
  /** False when it was done by a command on the server. */
  byOwner: boolean;
  /** The session that stays signed in. */
  keepSession?: string;
}

/** Ends what the old password opened, and tells its owner. */
export async function savePassword(trx: Transaction<DB>, change: Change) {
  const { accountId, now, action } = change;
  const changed = {
    password_hash: change.passwordHash,
    failed_attempts: 0,
    password_changed_at: now,
  };
  await trx
    .insertInto('user_credentials')
    .values({ account_id: accountId, ...changed })
    .onConflict((conflict) => conflict.column('account_id').doUpdateSet(changed))
    .execute();
  // After the row above is locked, so that nobody signs in with the old password in between.
  await deleteAccountSessions(trx, accountId, change.keepSession);
  await deleteResetToken(trx, accountId);
  await queueAccountEmail(trx, accountId, 'PASSWORD_CHANGED', now);

  const people = await trx
    .selectFrom('users')
    .select(['id', 'company_id'])
    .where('account_id', '=', accountId)
    .execute();
  for (const person of people) {
    // Until the next one, new rows belong to this company.
    await sql`SELECT set_config('app.company_id', ${person.company_id}, true)`.execute(trx);
    await recordAudit(trx, {
      actorId: change.byOwner ? person.id : null,
      action,
      targetType: 'USER',
      targetId: person.id,
      details: {},
    });
  }
}
