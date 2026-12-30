import { z } from 'zod';
import { hashPassword } from '../identity/password.js';
import type { Queryable } from '../platform/database/database.js';

export const PersonInput = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  fullName: z.string().trim().min(1).max(200),
  password: z.string().min(15).max(256),
});

/** Slow on purpose, so it is done before a transaction starts. */
export const prepareAccount = async (email: string, password: string) => ({
  email,
  passwordHash: await hashPassword(password),
});

export async function insertAccount(
  trx: Queryable,
  { email, passwordHash }: Awaited<ReturnType<typeof prepareAccount>>,
): Promise<string> {
  const account = await trx
    .insertInto('accounts')
    .values({ email })
    .onConflict((conflict) => conflict.doNothing())
    .returning('id')
    .executeTakeFirst();
  if (!account) throw new Error('Email này đã có tài khoản.');
  await trx
    .insertInto('user_credentials')
    .values({ account_id: account.id, password_hash: passwordHash })
    .execute();
  return account.id;
}
