import { sql, type RawBuilder } from 'kysely';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';
import { ROLES, type Role } from '../platform/http/access.js';

export const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60_000;

/** A person in one company. */
export const CurrentUser = z.strictObject({
  id: z.uuid(),
  email: z.string(),
  fullName: z.string(),
  roles: z.array(z.enum(ROLES)),
});
export type CurrentUser = z.infer<typeof CurrentUser>;

/** The role codes of a person, as a column. */
export const rolesOf = (userId: RawBuilder<unknown>) => sql<Role[]>`ARRAY(
  SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id
  WHERE ur.user_id = ${userId} ORDER BY r.code)`;

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest();

/** Returns the only copy of the token; the database keeps its hash. */
export async function insertSession(db: Queryable, accountId: string, now: Date): Promise<string> {
  const token = newToken();
  await db
    .insertInto('sessions')
    .values({
      account_id: accountId,
      token_hash: hashToken(token),
      created_at: now,
      expires_at: new Date(now.getTime() + SESSION_LIFETIME_MS),
    })
    .execute();
  return token;
}

export async function findSessionAccount(
  db: Queryable,
  token: string,
  now: Date,
): Promise<string | undefined> {
  const session = await db
    .selectFrom('sessions')
    .select('account_id')
    .where('token_hash', '=', hashToken(token))
    .where('expires_at', '>', now)
    .executeTakeFirst();
  return session?.account_id;
}

export async function deleteSession(db: Queryable, token: string) {
  await db.deleteFrom('sessions').where('token_hash', '=', hashToken(token)).execute();
}

export async function deleteAccountSessions(db: Queryable, accountId: string, except?: string) {
  await db
    .deleteFrom('sessions')
    .where('account_id', '=', accountId)
    .$if(except !== undefined, (rest) => rest.where('token_hash', '<>', hashToken(except!)))
    .execute();
}

export async function deleteExpiredSessions(db: Queryable, now: Date): Promise<number> {
  const result = await db
    .deleteFrom('sessions')
    .where('expires_at', '<=', now)
    .executeTakeFirstOrThrow();
  return Number(result.numDeletedRows);
}
