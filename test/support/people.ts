import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import type { Role } from '../../src/platform/http/access.js';
import { hashPassword } from '../../src/identity/password.js';

export const PASSWORD = 'a long enough password';
const hashed = hashPassword(PASSWORD);

export type { Role };
interface Person {
  status?: 'PENDING' | 'ACTIVE' | 'LOCKED' | 'INACTIVE';
  roles?: Role[];
  password?: boolean;
  fullName?: string;
}

/** Writes directly to the database, for facts that no API can create yet. */
export async function connectOwner(url: string) {
  const db = new Client({ connectionString: url });
  await db.connect();
  return {
    db,
    async addUser({
      status = 'ACTIVE',
      roles = [],
      password = true,
      fullName = 'Test User',
    }: Person = {}) {
      const id = randomUUID();
      const email = `u-${id}@example.test`;
      await db.query(
        `INSERT INTO users (id, email, full_name, status, deactivated_at)
         VALUES ($1, $2, $3, $4::text, CASE WHEN $4::text = 'INACTIVE' THEN now() END)`,
        [id, email, fullName, status],
      );
      if (password) {
        await db.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [
          id,
          await hashed,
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
