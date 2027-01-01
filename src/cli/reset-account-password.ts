import { sql } from 'kysely';
import type { z } from 'zod';
import { savePassword } from '../identity/save-password.js';
import type { Database } from '../platform/database/database.js';
import { PersonInput, prepareAccount } from './new-account.js';

const Input = PersonInput.pick({ email: true, password: true });

/** For someone who cannot sign in: a forgotten password, or one closed by too many failures. */
export async function resetPassword(
  platform: Database,
  input: z.input<typeof Input>,
): Promise<void> {
  const { email, password } = Input.parse(input);
  const { passwordHash } = await prepareAccount(email, password);
  await platform.transaction().execute(async (trx) => {
    const account = await trx
      .selectFrom('accounts')
      .select('id')
      .where(sql`lower(email)`, '=', email)
      .executeTakeFirst();
    if (!account) throw new Error('Không có tài khoản nào dùng email này.');
    await savePassword(trx, {
      accountId: account.id,
      passwordHash,
      now: new Date(),
      action: 'PASSWORD_RESET',
      byOwner: false,
    });
  });
}
