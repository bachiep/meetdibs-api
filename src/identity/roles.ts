import { sql } from 'kysely';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import type { Role } from '../platform/http/access.js';
import { recordAudit } from './audit-log.js';

/**
 * Serializes everything that can add or remove an administrator, until the transaction ends.
 * An advisory lock, because locking the ADMIN row would need the right to change roles.
 */
export async function lockAdministrators(trx: Queryable) {
  await sql`SELECT pg_advisory_xact_lock(hashtext('meetdibs:administrators'))`.execute(trx);
}

const administrators = (db: Queryable) =>
  db
    .selectFrom('users as u')
    .innerJoin('user_roles as ur', 'ur.user_id', 'u.id')
    .innerJoin('roles as r', 'r.id', 'ur.role_id')
    .select('u.id')
    .where('r.code', '=', 'ADMIN');

export async function administratorExists(db: Queryable): Promise<boolean> {
  return (await administrators(db).executeTakeFirst()) !== undefined;
}

/** The caller must hold the administrators lock, or two calls could both see the other person. */
export async function requireAnotherAdministrator(trx: Queryable, userId: string) {
  const other = await administrators(trx)
    .where('u.status', '=', 'ACTIVE')
    .where('u.id', '!=', userId)
    .executeTakeFirst();
  if (!other) {
    throw new AppError('INVALID_STATE', 'Phải còn ít nhất một quản trị viên đang hoạt động.');
  }
}

export async function grantRoles(
  trx: Queryable,
  userId: string,
  roles: readonly Role[],
  grantedBy: string | null,
) {
  if (roles.length === 0) return;
  await trx
    .insertInto('user_roles')
    .columns(['user_id', 'role_id', 'granted_by'])
    .expression((eb) =>
      eb
        .selectFrom('roles')
        .select((s) => [
          sql<string>`${userId}::uuid`.as('user_id'),
          s.ref('id').as('role_id'),
          sql<string | null>`${grantedBy}::uuid`.as('granted_by'),
        ])
        .where('code', 'in', roles),
    )
    .execute();
}

/** Makes these the person's only roles and returns them. */
export function replaceRoles(
  db: Database,
  change: { actorId: string; userId: string; roles: readonly Role[] },
): Promise<Role[]> {
  const { actorId, userId } = change;
  const wanted = [...change.roles].sort();
  return db.transaction().execute(async (trx) => {
    await lockAdministrators(trx);
    const user = await trx
      .selectFrom('users')
      .select('id')
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy người dùng.');

    const rows = await trx
      .selectFrom('user_roles as ur')
      .innerJoin('roles as r', 'r.id', 'ur.role_id')
      .select('r.code')
      .where('ur.user_id', '=', userId)
      .orderBy('r.code')
      .execute();
    const current = rows.map((row) => row.code as Role);
    const removed = current.filter((role) => !wanted.includes(role));
    const added = wanted.filter((role) => !current.includes(role));
    if (removed.length + added.length === 0) return wanted;
    if (removed.includes('ADMIN')) await requireAnotherAdministrator(trx, userId);

    if (removed.length > 0) {
      await trx
        .deleteFrom('user_roles')
        .where('user_id', '=', userId)
        .where('role_id', 'in', (eb) =>
          eb.selectFrom('roles').select('id').where('code', 'in', removed),
        )
        .execute();
    }
    await grantRoles(trx, userId, added, actorId);
    await recordAudit(trx, {
      actorId,
      action: 'ROLES_CHANGED',
      targetType: 'USER',
      targetId: userId,
      details: { from: current, to: wanted },
    });
    return wanted;
  });
}
