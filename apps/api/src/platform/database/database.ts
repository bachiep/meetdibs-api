import { Logger } from '@nestjs/common';
import { Kysely, PostgresDialect, type Transaction } from 'kysely';
import { Pool } from 'pg';
import type { DB } from './schema.js';

/** Injection token and type of the shared connection pool. */
export abstract class Database extends Kysely<DB> {}
/** What a repository function needs: the pool, or the transaction its caller opened. */
export type Queryable = Kysely<DB> | Transaction<DB>;

export function openDatabase(connectionString: string): Database {
  const pool = new Pool({
    connectionString,
    max: 10,
    connectionTimeoutMillis: 3_000,
    statement_timeout: 10_000,
    idle_in_transaction_session_timeout: 10_000,
  });
  // Without a listener, losing an idle connection would stop the whole process.
  pool.on('error', (error) => new Logger('Database').warn(`Idle connection lost: ${error.name}`));
  return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
}
