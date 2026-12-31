import { sql } from 'kysely';
import type { z } from 'zod';
import { recordAudit } from '../identity/audit-log.js';
import { deleteAccountSessions } from '../identity/sessions.js';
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
    const changed = {
      password_hash: passwordHash,
      failed_attempts: 0,
      password_changed_at: sql<Date>`now()`,
    };
    await trx
      .insertInto('user_credentials')
      .values({ account_id: account.id, ...changed })
      .onConflict((conflict) => conflict.column('account_id').doUpdateSet(changed))
      .execute();
    await deleteAccountSessions(trx, account.id);

    const people = await trx
      .selectFrom('users')
      .select(['id', 'company_id'])
      .where('account_id', '=', account.id)
      .execute();
    for (const person of people) {
      // Until the next one, new rows belong to this company.
      await sql`SELECT set_config('app.company_id', ${person.company_id}, true)`.execute(trx);
      await recordAudit(trx, {
        actorId: null,
        action: 'PASSWORD_RESET',
        targetType: 'USER',
        targetId: person.id,
        details: {},
      });
    }
  });
}
