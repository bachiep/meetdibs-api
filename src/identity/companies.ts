import { sql, type Transaction } from 'kysely';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';
import type { DB } from '../platform/database/schema.js';
import { AppError } from '../platform/errors.js';
import { recordAudit } from './audit-log.js';
import { grantRoles } from './roles.js';
import { rolesOf, type CurrentUser } from './sessions.js';

const REASONS = {
  PERSON_PENDING: 'Bạn chưa được kích hoạt ở công ty này.',
  PERSON_LOCKED: 'Bạn đang bị khóa ở công ty này.',
  PERSON_INACTIVE: 'Bạn không còn làm việc ở công ty này.',
  COMPANY_REJECTED: 'Công ty này chưa được duyệt.',
  COMPANY_SUSPENDED: 'Công ty này đang tạm khóa.',
  COMPANY_CLOSED: 'Công ty này đã đóng.',
} as const;
type Reason = keyof typeof REASONS;
export type PersonStatus = 'ACTIVE' | 'PENDING' | 'LOCKED' | 'INACTIVE';

export const MyCompanies = z.strictObject({
  items: z.array(
    z.strictObject({
      id: z.uuid(),
      name: z.string(),
      /** Why it cannot be opened now; `null` when it can. */
      unavailable: z.enum(Object.keys(REASONS) as [Reason, ...Reason[]]).nullable(),
    }),
  ),
});
export type MyCompanies = z.infer<typeof MyCompanies>;

/** A company that waits for approval is open: its owner is setting it up. */
const unavailable = sql<Reason | null>`CASE
  WHEN u.status <> 'ACTIVE' THEN 'PERSON_' || u.status
  WHEN c.status NOT IN ('PENDING', 'ACTIVE') THEN 'COMPANY_' || c.status END`;

const memberships = (platform: Queryable, accountId: string) =>
  platform
    .selectFrom('users as u')
    .innerJoin('companies as c', 'c.id', 'u.company_id')
    .where('u.account_id', '=', accountId);

/** Every company the account belongs to, also the ones it cannot open now. */
export async function listMyCompanies(
  platform: Queryable,
  accountId: string,
): Promise<MyCompanies> {
  const items = await memberships(platform, accountId)
    .select(['c.id', 'c.name', unavailable.as('unavailable')])
    .orderBy('c.name')
    .orderBy('c.id')
    .execute();
  return { items };
}

/** Who the account is in that company. Asked on every call, so that locking someone works at once. */
export async function enterCompany(
  platform: Queryable,
  accountId: string,
  companyId: string,
): Promise<CurrentUser> {
  const member = await memberships(platform, accountId)
    .select([
      'u.id',
      'u.email',
      'u.full_name as fullName',
      rolesOf(sql.ref('u.id')).as('roles'),
      unavailable.as('unavailable'),
    ])
    .where('u.company_id', '=', companyId)
    .executeTakeFirst();
  // The same answer as for a company that does not exist.
  if (!member) throw new AppError('NOT_FOUND', 'Không tìm thấy công ty.');
  const { unavailable: reason, ...user } = member;
  if (reason) throw companyUnavailable(reason);
  return user;
}

export const companyUnavailable = (reason: Reason) =>
  new AppError('COMPANY_UNAVAILABLE', REASONS[reason], { reason });

interface NewCompany {
  maxRooms?: number;
  name: string;
  owner: { accountId: string; email: string; fullName: string };
}

/** The company and its owner, who is its first administrator. Call `createCompany` of the catalog. */
export async function insertCompany(
  platform: Transaction<DB>,
  { name, owner, maxRooms }: NewCompany,
) {
  const [id, ownerId] = [randomUUID(), randomUUID()];
  // Until the end of the transaction, new rows belong to this company.
  await sql`SELECT set_config('app.company_id', ${id}, true)`.execute(platform);
  await platform
    .insertInto('companies')
    .values({
      id,
      name,
      status: 'ACTIVE',
      owner_id: ownerId,
      approved_at: sql`now()`,
      ...(maxRooms === undefined ? {} : { max_rooms: maxRooms }),
    })
    .execute();
  await platform
    .insertInto('users')
    .values({
      id: ownerId,
      account_id: owner.accountId,
      email: owner.email,
      full_name: owner.fullName,
      status: 'ACTIVE',
    })
    .execute();
  await grantRoles(platform, ownerId, ['ADMIN'], null);
  await recordAudit(platform, {
    actorId: null,
    action: 'ROLES_CHANGED',
    targetType: 'USER',
    targetId: ownerId,
    details: { from: [], to: ['ADMIN'] },
  });
  return { id, ownerId };
}

export async function companyExists(platform: Queryable): Promise<boolean> {
  return (
    (await platform.selectFrom('companies').select('id').limit(1).executeTakeFirst()) !== undefined
  );
}
