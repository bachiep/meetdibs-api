import { sql } from 'kysely';
import { z } from 'zod';
import type { Database, Queryable } from '../platform/database/database.js';
import { recordAudit } from './audit-log.js';
import { hashPassword } from './password.js';

export const NewPassword = z.string().min(15).max(256);
const AdminInput = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  fullName: z.string().trim().min(1).max(200),
  password: NewPassword,
});

/**
 * Serializes everything that can add or remove an administrator, until the transaction ends.
 * An advisory lock, because locking the ADMIN row would need the right to change roles.
 */
export async function lockAdministrators(trx: Queryable) {
  await sql`SELECT pg_advisory_xact_lock(hashtext('meetdibs:administrators'))`.execute(trx);
}

export async function administratorExists(db: Queryable): Promise<boolean> {
  const found = await db
    .selectFrom('user_roles as ur')
    .innerJoin('roles as r', 'r.id', 'ur.role_id')
    .select('ur.user_id')
    .where('r.code', '=', 'ADMIN')
    .limit(1)
    .orderBy('ur.user_id')
    .executeTakeFirst();
  return found !== undefined;
}

/** Does nothing when any administrator exists, so running the command again is harmless. */
export async function createFirstAdmin(
  db: Database,
  input: z.input<typeof AdminInput>,
): Promise<'CREATED' | 'EXISTS'> {
  const { email, fullName, password } = AdminInput.parse(input);
  const passwordHash = await hashPassword(password);
  return db.transaction().execute(async (trx) => {
    await lockAdministrators(trx);
    if (await administratorExists(trx)) return 'EXISTS';
    const { id } = await trx
      .insertInto('users')
      .values({ email, full_name: fullName, status: 'ACTIVE' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('user_credentials')
      .values({ user_id: id, password_hash: passwordHash })
      .execute();
    await trx
      .insertInto('user_roles')
      .columns(['user_id', 'role_id'])
      .expression((eb) =>
        eb
          .selectFrom('roles')
          .select((s) => [s.val(id).as('user_id'), 'id'])
          .where('code', '=', 'ADMIN'),
      )
      .execute();
    await recordAudit(trx, {
      actorId: null,
      action: 'ROLES_CHANGED',
      targetType: 'USER',
      targetId: id,
      details: { from: [], to: ['ADMIN'] },
    });
    return 'CREATED';
  });
}
