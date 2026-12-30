import { randomUUID } from 'node:crypto';
import type { Role } from '../../src/platform/http/access.js';
import { hashPassword } from '../../src/identity/password.js';
import { COMPANY, connectTo } from './company.js';

export const PASSWORD = 'a long enough password';
const hashed = hashPassword(PASSWORD);

export type { Role };
interface Person {
  status?: 'PENDING' | 'ACTIVE' | 'LOCKED' | 'INACTIVE';
  roles?: Role[];
  password?: boolean;
  fullName?: string;
  /** Someone who already works for another company. */
  account?: { accountId: string; email: string };
}

/** Writes directly to the database of one company, for facts that no API can create yet. */
export async function connectOwner(url: string, companyId = COMPANY) {
  const db = await connectTo(url, companyId);
  return {
    db,
    async addUser({
      status = 'ACTIVE',
      roles = [],
      password = true,
      fullName = 'Test User',
      account,
    }: Person = {}) {
      const id = randomUUID();
      const { accountId, email } = account ?? {
        accountId: randomUUID(),
        email: `u-${id}@example.test`,
      };
      if (!account) {
        await db.query('INSERT INTO accounts (id, email) VALUES ($1, $2)', [accountId, email]);
        if (password) {
          await db.query(
            'INSERT INTO user_credentials (account_id, password_hash) VALUES ($1, $2)',
            [accountId, await hashed],
          );
        }
      }
      await db.query(
        `INSERT INTO users (id, account_id, email, full_name, status, deactivated_at)
         VALUES ($1, $2, $3, $4, $5::text, CASE WHEN $5::text = 'INACTIVE' THEN now() END)`,
        [id, accountId, email, fullName, status],
      );
      await db.query(
        'INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = ANY($2)',
        [id, roles],
      );
      return { id, accountId, email };
    },
  };
}
