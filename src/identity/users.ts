import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { PageQuery } from '../platform/http/page.js';
import { recordAudit } from './audit-log.js';
import type { PersonStatus } from './companies.js';
import { Department, requireDepartment } from './departments.js';
import { lockCompany, requireAnotherAdministrator } from './roles.js';
import { CurrentUser, rolesOf } from './sessions.js';

const STATUSES = ['ACTIVE', 'PENDING', 'LOCKED', 'INACTIVE'] as const satisfies PersonStatus[];

export const Person = CurrentUser.extend({
  status: z.enum(STATUSES),
  department: Department.nullable(),
  /** Cannot be locked or removed. */
  isOwner: z.boolean(),
});
export type Person = z.infer<typeof Person>;
export const UserList = z.strictObject({ items: z.array(Person), total: z.int() });

export const UserQuery = PageQuery.extend({
  /** A part of the name or the email. Capitals and accents do not matter. */
  q: z.string().trim().max(100).default(''),
  status: z.enum(STATUSES).optional(),
});
export type UserQuery = z.infer<typeof UserQuery>;

export const FullName = z.string().trim().min(1).max(200);
export const PersonChange = z
  .strictObject({ fullName: FullName.optional(), departmentId: z.uuid().nullable().optional() })
  .refine((change) => Object.keys(change).length > 0);
export type PersonChange = z.infer<typeof PersonChange>;

export const NewPersonStatus = z.strictObject({ status: z.enum(['ACTIVE', 'LOCKED', 'INACTIVE']) });
export type NewPersonStatus = z.infer<typeof NewPersonStatus>;

/** "Đặng Hà" becomes "dang ha": most people search without typing the accents. */
const plain = (text: RawBuilder<unknown>) =>
  sql`translate(regexp_replace(normalize(lower(${text}), NFD), '[\u0300-\u036f]', '', 'g'), 'đĐ', 'dd')`;

const nameOrEmailHas = (q: string) =>
  sql<boolean>`strpos(${plain(sql`u.full_name || ' ' || u.email`)}, ${plain(sql`${q}::text`)}) > 0`;

const people = (db: Queryable) =>
  db
    .selectFrom('users as u')
    .innerJoin('companies as c', 'c.id', 'u.company_id')
    .leftJoin('departments as d', 'd.id', 'u.department_id')
    .select([
      'u.id',
      'u.email',
      'u.full_name as fullName',
      rolesOf(sql.ref('u.id')).as('roles'),
      sql<PersonStatus>`u.status`.as('status'),
      'd.id as departmentId',
      'd.name as departmentName',
      sql<boolean>`c.owner_id = u.id`.as('isOwner'),
    ]);

type Row = Awaited<ReturnType<ReturnType<typeof people>['executeTakeFirstOrThrow']>>;
const toPerson = ({ departmentId, departmentName, ...person }: Row): Person => ({
  ...person,
  department:
    departmentId !== null && departmentName !== null
      ? { id: departmentId, name: departmentName }
      : null,
});

export async function listUsers(
  db: Queryable,
  { page, pageSize, q, status }: UserQuery,
): Promise<z.infer<typeof UserList>> {
  const matches = sql<boolean>`(${status ?? null}::text IS NULL OR u.status = ${status ?? null})
    AND ${nameOrEmailHas(q)}`;
  const [rows, count] = await Promise.all([
    people(db)
      .where(matches)
      .orderBy('u.full_name')
      .orderBy('u.id')
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    db
      .selectFrom('users as u')
      .select((eb) => eb.cast<number>(eb.fn.countAll(), 'integer').as('total'))
      .where(matches)
      .executeTakeFirstOrThrow(),
  ]);
  return { items: rows.map(toPerson), total: count.total };
}

export const PeopleSearch = z.strictObject({ q: z.string().trim().min(2).max(100) });
export const PeopleFound = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      fullName: z.string(),
      email: z.string(),
      department: z.string().nullable(),
    }),
  ),
});

/** The people who can be invited to a meeting, the first ten. */
export async function searchPeople(
  db: Queryable,
  { q }: z.infer<typeof PeopleSearch>,
): Promise<z.infer<typeof PeopleFound>> {
  const items = await db
    .selectFrom('users as u')
    .leftJoin('departments as d', 'd.id', 'u.department_id')
    .select(['u.id', 'u.full_name as fullName', 'u.email', 'd.name as department'])
    .where('u.status', '=', 'ACTIVE')
    .where(nameOrEmailHas(q))
    .orderBy('u.full_name')
    .orderBy('u.id')
    .limit(10)
    .execute();
  return { items };
}

export async function getPerson(db: Queryable, id: string): Promise<Person> {
  const row = await people(db).where('u.id', '=', id).executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Không tìm thấy người dùng.');
  return toPerson(row);
}

export const changePerson = (
  db: Database,
  now: Date,
  id: string,
  { fullName, departmentId }: PersonChange,
): Promise<Person> =>
  db.transaction().execute(async (trx) => {
    if (departmentId) await requireDepartment(trx, departmentId);
    const changed = await trx
      .updateTable('users')
      .set({ full_name: fullName, department_id: departmentId, updated_at: now })
      .where('id', '=', id)
      .where('status', '<>', 'INACTIVE')
      .executeTakeFirstOrThrow();
    if (!changed.numUpdatedRows) {
      await getPerson(trx, id);
      throw new AppError('INVALID_STATE', 'Không thể sửa hồ sơ nhân viên đã ngừng dùng.');
    }
    return getPerson(trx, id);
  });

/** Works on the very next call, see `enterCompany`. The meetings they organize stay (BR-14). */
export const setPersonStatus = (
  db: Database,
  now: Date,
  actorId: string,
  id: string,
  { status }: NewPersonStatus,
): Promise<Person> =>
  db.transaction().execute(async (trx) => {
    await lockCompany(trx);
    const person = await getPerson(trx, id);
    if (person.status === status) return person;
    if (person.status === 'INACTIVE' || person.status === 'PENDING') {
      throw new AppError('INVALID_STATE', 'Hãy gửi lời mời để người này vào lại công ty.');
    }
    if (status !== 'ACTIVE') {
      if (id === actorId) {
        throw new AppError('INVALID_STATE', 'Bạn không tự khóa hay ngừng dùng chính mình được.');
      }
      if (person.isOwner) {
        throw new AppError('INVALID_STATE', 'Không khóa hay ngừng dùng chủ công ty được.');
      }
      if (person.roles.includes('ADMIN')) await requireAnotherAdministrator(trx, id);
    }
    await trx
      .updateTable('users')
      .set({ status, deactivated_at: status === 'INACTIVE' ? now : null, updated_at: now })
      .where('id', '=', id)
      .execute();
    await recordAudit(trx, {
      actorId,
      action: 'PERSON_STATUS_CHANGED',
      targetType: 'USER',
      targetId: id,
      details: { from: person.status, to: status },
    });
    return { ...person, status };
  });
