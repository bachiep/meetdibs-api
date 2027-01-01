import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';

export const Department = z.strictObject({ id: z.uuid(), name: z.string() });
export const DepartmentList = z.strictObject({ items: z.array(Department) });

/** Those that can be chosen. */
export async function listDepartments(db: Queryable): Promise<z.infer<typeof DepartmentList>> {
  const items = await db
    .selectFrom('departments')
    .select(['id', 'name'])
    .where('status', '=', 'ACTIVE')
    .orderBy('name')
    .orderBy('id')
    .execute();
  return { items };
}

export async function requireDepartment(db: Queryable, id: string) {
  const department = await db
    .selectFrom('departments')
    .select('id')
    .where('id', '=', id)
    .where('status', '=', 'ACTIVE')
    .executeTakeFirst();
  if (!department) throw new AppError('NOT_FOUND', 'Không tìm thấy phòng ban.');
}
