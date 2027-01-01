import { z } from 'zod';
import { isCommonPassword, NewPassword } from '../identity/password-rules.js';
import { hashPassword } from '../identity/password.js';
import type { Queryable } from '../platform/database/database.js';

export const PersonInput = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  fullName: z.string().trim().min(1).max(200),
  password: NewPassword,
});

/** Slow on purpose, so it is done before a transaction starts. */
export async function prepareAccount(email: string, password: string) {
  if (isCommonPassword(password, email)) throw new Error('Mật khẩu này quá phổ biến.');
  return { email, passwordHash: await hashPassword(password) };
}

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
