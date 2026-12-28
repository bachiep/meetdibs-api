import { sql, type RawBuilder } from 'kysely';
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';
import { ROLES, type Role } from '../platform/http/access.js';

export const SESSION_LIFETIME_MS = 7 * 24 * 60 * 60_000;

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

const hashToken = (token: string) => createHash('sha256').update(token).digest();

/** Returns the only copy of the token; the database keeps its hash. */
export async function insertSession(db: Queryable, userId: string, now: Date): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db
    .insertInto('sessions')
    .values({
      user_id: userId,
      token_hash: hashToken(token),
      created_at: now,
      expires_at: new Date(now.getTime() + SESSION_LIFETIME_MS),
    })
    .execute();
  return token;
}

/** Reads the person and their roles on every call, so that locking and role changes apply at once. */
export function findSessionUser(
  db: Queryable,
  token: string,
  now: Date,
): Promise<CurrentUser | undefined> {
  return db
    .selectFrom('sessions as s')
    .innerJoin('users as u', 'u.id', 's.user_id')
    .select(['u.id', 'u.email', 'u.full_name as fullName', rolesOf(sql.ref('u.id')).as('roles')])
    .where('s.token_hash', '=', hashToken(token))
    .where('s.expires_at', '>', now)
    .where('u.status', '=', 'ACTIVE')
    .executeTakeFirst();
}

export async function deleteSession(db: Queryable, token: string) {
  await db.deleteFrom('sessions').where('token_hash', '=', hashToken(token)).execute();
}

export async function deleteUserSessions(db: Queryable, userId: string) {
  await db.deleteFrom('sessions').where('user_id', '=', userId).execute();
}

export async function deleteExpiredSessions(db: Queryable, now: Date): Promise<number> {
  const result = await db
    .deleteFrom('sessions')
    .where('expires_at', '<=', now)
    .executeTakeFirstOrThrow();
  return Number(result.numDeletedRows);
}
