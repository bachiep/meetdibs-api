import { Logger } from '@nestjs/common';
import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './schema.js';

/** A database as one account sees it. */
export type Database = Kysely<DB>;
/** What a repository function needs: the database, or the transaction its caller opened. */
export type Queryable = Database | Transaction<DB>;

export function openPool(connectionString: string, max = 10): Pool {
  const pool = new Pool({
    connectionString,
    max,
    connectionTimeoutMillis: 3_000,
    statement_timeout: 10_000,
    idle_in_transaction_session_timeout: 10_000,
  });
  // Without a listener, losing an idle connection would stop the whole process.
  pool.on('error', (error) => new Logger('Database').warn(`Idle connection lost: ${error.name}`));
  return pool;
}

export const openDatabase = (connectionString: string): Database =>
  new Kysely<DB>({ dialect: new PostgresDialect({ pool: openPool(connectionString) }) });
