import { sql } from 'kysely';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import type { Role } from '../platform/http/access.js';
import { recordAudit } from './audit-log.js';

/**
 * Serializes everything that can add or remove an administrator of the company, until the
 * transaction ends. The connection sees one company, so this locks that row and no other.
 */
export async function lockCompany(trx: Queryable) {
  return trx.selectFrom('companies').select('owner_id').forNoKeyUpdate().executeTakeFirstOrThrow();
}

/** The caller must hold the company's lock, or two calls could both see the other person. */
export async function requireAnotherAdministrator(trx: Queryable, userId: string) {
  const other = await trx
    .selectFrom('users as u')
    .innerJoin('user_roles as ur', 'ur.user_id', 'u.id')
    .innerJoin('roles as r', 'r.id', 'ur.role_id')
    .select('u.id')
    .where('r.code', '=', 'ADMIN')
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
    const company = await lockCompany(trx);
    const user = await trx
      .selectFrom('users')
      .select(['id', 'status'])
      .where('id', '=', userId)
      .executeTakeFirst();
    if (!user) throw new AppError('NOT_FOUND', 'Không tìm thấy người dùng.');
    if (user.status === 'INACTIVE')
      throw new AppError('INVALID_STATE', 'Không thể đổi vai trò nhân viên đã ngừng dùng.');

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
    if (removed.includes('ADMIN')) {
      await requireAnotherAdministrator(trx, userId);
      if (user.id === company.owner_id) {
        throw new AppError('FORBIDDEN', 'Không thể bỏ quyền quản trị của chủ công ty.');
      }
    }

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
