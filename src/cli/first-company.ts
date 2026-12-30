import { sql } from 'kysely';
import { z } from 'zod';
import { createCompany } from '../catalog/create-company.js';
import { companyExists } from '../identity/companies.js';
import type { Database } from '../platform/database/database.js';
import { insertAccount, PersonInput, prepareAccount } from './new-account.js';

const Input = PersonInput.extend({ companyName: z.string().trim().min(1).max(200) });

/** Does nothing when there is any company, so running the command again is harmless. */
export async function createFirstCompany(
  platform: Database,
  input: z.input<typeof Input>,
): Promise<'CREATED' | 'EXISTS'> {
  const { companyName, email, fullName, password } = Input.parse(input);
  const account = await prepareAccount(email, password);
  return platform.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('meetdibs:first-company'))`.execute(trx);
    if (await companyExists(trx)) return 'EXISTS';
    const accountId = await insertAccount(trx, account);
    await createCompany(trx, { name: companyName, owner: { accountId, email, fullName } });
    return 'CREATED';
  });
}
