import { sql } from 'kysely';
import type { Queryable } from '../platform/database/database.js';
import { hashToken, newToken } from './sessions.js';

export const RESET_MINUTES = 30;
const PURPOSE = 'RESET_PASSWORD';

// Issuing, redeeming and changing a password must agree on the same lock.
export async function lockAccount(db: Queryable, accountId: string) {
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(${accountId}, 0))`.execute(db);
}

/** Delayed deliveries can span several hourly windows. Keep only the newest three links. */
export async function insertResetToken(
  db: Queryable,
  accountId: string,
  emailId: string,
  now: Date,
) {
  await lockAccount(db, accountId);
  const older = await db
    .selectFrom('account_tokens')
    .select('source_email_id')
    .where('account_id', '=', accountId)
    .where('purpose', '=', PURPOSE)
    .where('source_email_id', '!=', emailId)
    .orderBy('expires_at', 'desc')
    .orderBy('source_email_id', 'desc')
    .offset(2)
    .execute();
  if (older.length) {
    await db
      .deleteFrom('account_tokens')
      .where('account_id', '=', accountId)
      .where('purpose', '=', PURPOSE)
      .where(
        'source_email_id',
        'in',
        older.map((row) => row.source_email_id),
      )
      .execute();
  }
  const token = newToken();
  const link = {
    token_hash: hashToken(token),
    expires_at: new Date(now.getTime() + RESET_MINUTES * 60_000),
  };
  await db
    .insertInto('account_tokens')
    .values({ account_id: accountId, purpose: PURPOSE, source_email_id: emailId, ...link })
    .onConflict((conflict) =>
      conflict.columns(['account_id', 'purpose', 'source_email_id']).doUpdateSet(link),
    )
    .execute();
  return token;
}

export const findResetToken = (db: Queryable, token: string, now: Date) =>
  db
    .selectFrom('account_tokens as t')
    .innerJoin('accounts as a', 'a.id', 't.account_id')
    .select(['a.id as accountId', 'a.email'])
    .where('t.token_hash', '=', hashToken(token))
    .where('t.purpose', '=', PURPOSE)
    .where('t.expires_at', '>', now)
    .executeTakeFirst();

/** True for one caller only, also when two use the same link at once. */
export async function useResetToken(db: Queryable, token: string, now: Date): Promise<boolean> {
  const used = await db
    .deleteFrom('account_tokens')
    .where('token_hash', '=', hashToken(token))
    .where('purpose', '=', PURPOSE)
    .where('expires_at', '>', now)
    .executeTakeFirstOrThrow();
  return used.numDeletedRows === 1n;
}

export async function deleteResetToken(db: Queryable, accountId: string) {
  await db
    .deleteFrom('account_tokens')
    .where('account_id', '=', accountId)
    .where('purpose', '=', PURPOSE)
    .execute();
}
