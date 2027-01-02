import { sql, type Transaction } from 'kysely';
import { z } from 'zod';
import type { CompanyDatabases } from '../platform/database/company-databases.js';
import type { Database, Queryable } from '../platform/database/database.js';
import type { DB } from '../platform/database/schema.js';
import { AppError } from '../platform/errors.js';
import type { Role } from '../platform/http/access.js';
import { recordAudit } from './audit-log.js';
import { listMyCompanies, type MyCompanies } from './companies.js';
import { hashPassword } from './password.js';
import { isCommonPassword, refusePassword } from './password-rules.js';
import { hasConsented, recordConsent, requireConsent } from './privacy.js';
import { grantRoles } from './roles.js';
import { hashToken, insertSession } from './sessions.js';

export const InvitationView = z.strictObject({
  company: z.string(),
  /** Only while nobody has an account with it: whoever found a link learns nobody's address. */
  email: z.string().nullable(),
  hasAccount: z.boolean(),
  mustConsent: z.boolean(),
});
export type InvitationView = z.infer<typeof InvitationView>;

const deadLink = () =>
  new AppError(
    'INVALID_STATE',
    'Lời mời đã hết hạn, đã được nhận hoặc bị thu hồi. Hãy nhờ quản trị viên gửi lại.',
  );
const hasAccount = () =>
  new AppError('INVALID_STATE', 'Email này đã có tài khoản. Hãy đăng nhập để nhận lời mời.');

const findInvitation = (platform: Queryable, token: string, now: Date) =>
  platform
    .selectFrom('invitations as i')
    .innerJoin('companies as c', 'c.id', 'i.company_id')
    .leftJoin('accounts as a', (join) => join.on(sql`lower(a.email)`, '=', sql`lower(i.email)`))
    .select([
      'i.id',
      'i.email',
      'i.roles',
      'i.company_id as companyId',
      'i.department_id as departmentId',
      'i.invited_by as invitedBy',
      'c.name as company',
      'a.id as accountId',
    ])
    .where('i.token_hash', '=', hashToken(token))
    .where('i.expires_at', '>', now)
    .where('c.status', '=', 'ACTIVE')
    .executeTakeFirst();
type Invitation = NonNullable<Awaited<ReturnType<typeof findInvitation>>>;

export async function viewInvitation(
  platform: Queryable,
  now: Date,
  token: string,
): Promise<InvitationView> {
  const found = await findInvitation(platform, token, now);
  if (!found) throw deadLink();
  const { company, email, accountId } = found;
  return {
    company,
    email: accountId ? null : email,
    hasAccount: accountId !== null,
    mustConsent: !accountId || !(await hasConsented(platform, accountId)),
  };
}

interface NewPerson {
  token: string;
  fullName: string;
  password: string;
  privacyVersion?: string | undefined;
}

/** For somebody without an account: makes one and signs in. */
export async function joinAsNewPerson(
  platform: Database,
  companies: CompanyDatabases,
  now: Date,
  { token, fullName, password, privacyVersion }: NewPerson,
): Promise<{ token: string; companies: MyCompanies }> {
  const invitation = await findInvitation(platform, token, now);
  if (!invitation) throw deadLink();
  if (invitation.accountId) throw hasAccount();
  requireConsent(privacyVersion);
  if (isCommonPassword(password, invitation.email)) throw refusePassword('password', 'common');
  const passwordHash = await hashPassword(password);

  return whileActive(companies, invitation.companyId, () =>
    platform.transaction().execute(async (trx) => {
      await takeInvitation(trx, invitation, token, now);
      const account = await trx
        .insertInto('accounts')
        .values({ email: invitation.email })
        .onConflict((conflict) => conflict.doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!account) throw hasAccount(); // made a moment ago, through another company
      await trx
        .insertInto('user_credentials')
        .values({ account_id: account.id, password_hash: passwordHash, password_changed_at: now })
        .execute();
      await recordConsent(trx, account.id, now);
      await addToCompany(trx, invitation, account.id, fullName, now);
      return {
        token: await insertSession(trx, account.id, now),
        companies: await listMyCompanies(trx, account.id),
      };
    }),
  );
}

/** For somebody who is signed in. */
export async function joinWithAccount(
  platform: Database,
  companies: CompanyDatabases,
  now: Date,
  accountId: string,
  { token, privacyVersion }: { token: string; privacyVersion?: string | undefined },
): Promise<MyCompanies> {
  const invitation = await findInvitation(platform, token, now);
  if (!invitation) throw deadLink();
  if (invitation.accountId !== accountId) {
    throw new AppError('FORBIDDEN', 'Lời mời này dành cho một email khác.');
  }
  const mustConsent = !(await hasConsented(platform, accountId));
  if (mustConsent) requireConsent(privacyVersion);
  // The name they go by elsewhere; each company has its own, and they can change it.
  const profile = await platform
    .selectFrom('users')
    .select('full_name')
    .where('account_id', '=', accountId)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(1)
    .executeTakeFirst();

  return whileActive(companies, invitation.companyId, () =>
    platform.transaction().execute(async (trx) => {
      await takeInvitation(trx, invitation, token, now);
      if (mustConsent) await recordConsent(trx, accountId, now);
      await addToCompany(trx, invitation, accountId, profile?.full_name ?? invitation.email, now);
      return listMyCompanies(trx, accountId);
    }),
  );
}

// The platform role cannot lock companies. Hold the tenant's shared lock until
// the platform transaction commits. All writes stay in that one transaction.
function whileActive<T>(companies: CompanyDatabases, companyId: string, accept: () => Promise<T>) {
  return companies
    .open(companyId)
    .transaction()
    .execute(async (trx) => {
      const company = await trx
        .selectFrom('companies')
        .select('status')
        .where('id', '=', companyId)
        .forShare()
        .executeTakeFirst();
      if (company?.status !== 'ACTIVE') throw deadLink();
      return accept();
    });
}

/** Only one of two clicks at once gets it, and not when it was sent again in between. */
async function takeInvitation(trx: Transaction<DB>, { id }: Invitation, token: string, now: Date) {
  const taken = await trx
    .deleteFrom('invitations')
    .where('id', '=', id)
    .where('token_hash', '=', hashToken(token))
    .where('expires_at', '>', now)
    .executeTakeFirst();
  if (taken.numDeletedRows === 0n) throw deadLink();
}

async function addToCompany(
  trx: Transaction<DB>,
  { companyId, email, departmentId, invitedBy, roles }: Invitation,
  accountId: string,
  fullName: string,
  now: Date,
) {
  // Until the end of the transaction, new rows belong to this company.
  await sql`SELECT set_config('app.company_id', ${companyId}, true)`.execute(trx);
  const back = await trx
    .updateTable('users')
    .set({
      status: 'ACTIVE',
      deactivated_at: null,
      department_id: departmentId,
      updated_at: now,
    })
    .where('company_id', '=', companyId)
    .where('account_id', '=', accountId)
    .where('status', '=', 'INACTIVE')
    .returning('id')
    .executeTakeFirst();
  const person =
    back ??
    (await trx
      .insertInto('users')
      .values({
        account_id: accountId,
        email,
        full_name: fullName,
        status: 'ACTIVE',
        department_id: departmentId,
      })
      .onConflict((conflict) => conflict.doNothing())
      .returning('id')
      .executeTakeFirst());
  if (!person) throw new AppError('INVALID_STATE', 'Bạn đã là nhân viên của công ty này.');

  // What they could do before they left does not come back with them.
  await trx.deleteFrom('user_roles').where('user_id', '=', person.id).execute();
  await grantRoles(trx, person.id, roles as Role[], invitedBy);
  await recordAudit(trx, {
    actorId: invitedBy,
    action: 'ROLES_CHANGED',
    targetType: 'USER',
    targetId: person.id,
    details: { from: [], to: roles },
  });
}
