import type { Queryable } from '../platform/database/database.js';
import { hashToken, newToken } from './sessions.js';

export const RESET_MINUTES = 30;
const PURPOSE = 'RESET_PASSWORD';

/** Returns the only copy of the token. The link before it stops working. */
export async function insertResetToken(db: Queryable, accountId: string, now: Date) {
  const token = newToken();
  const link = {
    token_hash: hashToken(token),
    expires_at: new Date(now.getTime() + RESET_MINUTES * 60_000),
  };
  await db
    .insertInto('account_tokens')
    .values({ account_id: accountId, purpose: PURPOSE, ...link })
    .onConflict((conflict) => conflict.columns(['account_id', 'purpose']).doUpdateSet(link))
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
