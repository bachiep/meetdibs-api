import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { Role } from '../../src/platform/http/access.js';
import { hashPassword } from '../../src/identity/password.js';
import { PASSWORD } from './people.js';

interface OldPerson {
  status?: 'ACTIVE' | 'LOCKED' | 'INACTIVE';
  roles?: Role[];
  password?: boolean;
}

/** Adds people the way the code before `0009` did: no account, and the password on the person. */
export async function connectBeforeAccounts(url: string) {
  const db = new Client({ connectionString: url });
  await db.connect();
  return {
    db,
    async addUser({ status = 'ACTIVE', roles = [], password = true }: OldPerson = {}) {
      const id = randomUUID();
      const email = `u-${id}@example.test`;
      await db.query(
        `INSERT INTO users (id, email, full_name, status, deactivated_at)
         VALUES ($1, $2, 'Test User', $3::text, CASE WHEN $3::text = 'INACTIVE' THEN now() END)`,
        [id, email, status],
      );
      if (password) {
        await db.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [
          id,
          await hashPassword(PASSWORD),
        ]);
      }
      await db.query(
        'INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = ANY($2)',
        [id, roles],
      );
      return { id, email };
    },
  };
}
