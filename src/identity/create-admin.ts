import { z } from 'zod';
import type { Database } from '../platform/database/database.js';
import { recordAudit } from './audit-log.js';
import { hashPassword } from './password.js';
import { administratorExists, grantRoles, lockAdministrators } from './roles.js';

export const NewPassword = z.string().min(15).max(256);
const AdminInput = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  fullName: z.string().trim().min(1).max(200),
  password: NewPassword,
});

/** Does nothing when any administrator exists, so running the command again is harmless. */
export async function createFirstAdmin(
  db: Database,
  input: z.input<typeof AdminInput>,
): Promise<'CREATED' | 'EXISTS'> {
  const { email, fullName, password } = AdminInput.parse(input);
  const passwordHash = await hashPassword(password);
  return db.transaction().execute(async (trx) => {
    await lockAdministrators(trx);
    if (await administratorExists(trx)) return 'EXISTS';
    const { id } = await trx
      .insertInto('users')
      .values({ email, full_name: fullName, status: 'ACTIVE' })
      .returning('id')
      .executeTakeFirstOrThrow();
    await trx
      .insertInto('user_credentials')
      .values({ user_id: id, password_hash: passwordHash })
      .execute();
    await grantRoles(trx, id, ['ADMIN'], null);
    await recordAudit(trx, {
      actorId: null,
      action: 'ROLES_CHANGED',
      targetType: 'USER',
      targetId: id,
      details: { from: [], to: ['ADMIN'] },
    });
    return 'CREATED';
  });
}
