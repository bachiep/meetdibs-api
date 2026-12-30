import { sql } from 'kysely';
import { z } from 'zod';
import { createCompany } from '../catalog/create-company.js';
import { companyExists } from '../identity/companies.js';
import { hashPassword } from '../identity/password.js';
import type { Database } from '../platform/database/database.js';

const Input = z.strictObject({
  companyName: z.string().trim().min(1).max(200),
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  fullName: z.string().trim().min(1).max(200),
  password: z.string().min(15).max(256),
});

/** Does nothing when there is any company, so running the command again is harmless. */
export async function createFirstCompany(
  platform: Database,
  input: z.input<typeof Input>,
): Promise<'CREATED' | 'EXISTS'> {
  const { companyName, email, fullName, password } = Input.parse(input);
  const passwordHash = await hashPassword(password);
  return platform.transaction().execute(async (trx) => {
    await sql`SELECT pg_advisory_xact_lock(hashtext('meetdibs:first-company'))`.execute(trx);
    if (await companyExists(trx)) return 'EXISTS';
    const { id: accountId } = await trx
      .insertInto('accounts')
      .values({ email })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('user_credentials')
      .values({ account_id: accountId, password_hash: passwordHash })
      .execute();
    await createCompany(trx, { name: companyName, owner: { accountId, email, fullName } });
    return 'CREATED';
  });
}
