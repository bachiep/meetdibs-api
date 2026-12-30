import { sql } from 'kysely';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';
import type { PageQuery } from '../platform/http/page.js';
import { CurrentUser, rolesOf } from './sessions.js';

export const UserList = z.strictObject({ items: z.array(CurrentUser), total: z.int() });

export async function listUsers(
  db: Queryable,
  { page, pageSize }: PageQuery,
): Promise<z.infer<typeof UserList>> {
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
