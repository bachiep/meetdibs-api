import { sql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { recordAudit } from '../identity/audit-log.js';
import { grantRoles } from '../identity/roles.js';
import type { Database } from '../platform/database/database.js';
import { ROLES } from '../platform/http/access.js';
import { insertAccount, PersonInput, prepareAccount } from './new-account.js';

const Input = PersonInput.extend({ roles: z.array(z.enum(ROLES)).min(1).readonly() });

/** Adds somebody new to a company, ready to sign in. For as long as invitations cannot be sent. */
export async function addPerson(
  platform: Database,
  companyId: string,
  input: z.input<typeof Input>,
): Promise<void> {
  const { email, fullName, password, roles } = Input.parse(input);
  const wanted = [...new Set(roles)].sort();
  const account = await prepareAccount(email, password);
  await platform.transaction().execute(async (trx) => {
    // Until the end of the transaction, new rows belong to this company.
    await sql`SELECT set_config('app.company_id', ${companyId}, true)`.execute(trx);
    const id = randomUUID();
    await trx
      .insertInto('users')
      .values({
        id,
        account_id: await insertAccount(trx, account),
        email,
        full_name: fullName,
        status: 'ACTIVE',
      })
      .execute();
    await grantRoles(trx, id, wanted, null);
    await recordAudit(trx, {
      actorId: null,
      action: 'ROLES_CHANGED',
      targetType: 'USER',
      targetId: id,
      details: { from: [], to: wanted },
    });
  });
}
