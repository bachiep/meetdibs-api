import { sql } from 'kysely';
import type { Queryable } from '../platform/database/database.js';
import { rolesOf } from './sessions.js';

export async function listUsers(
  db: Queryable,
  { page, pageSize }: { page: number; pageSize: number },
) {
  const [items, count] = await Promise.all([
    db
      .selectFrom('users as u')
      .select(['u.id', 'u.email', 'u.full_name as fullName', rolesOf(sql.ref('u.id')).as('roles')])
      .orderBy('u.full_name')
      .orderBy('u.id')
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    db
      .selectFrom('users')
      .select((eb) => eb.cast<number>(eb.fn.countAll(), 'integer').as('total'))
      .executeTakeFirstOrThrow(),
  ]);
  return { items, total: count.total };
}
