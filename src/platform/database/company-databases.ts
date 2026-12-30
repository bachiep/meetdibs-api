import { Kysely, PostgresDialect } from 'kysely';
import type { Pool, PoolClient } from 'pg';
import { openPool, type Database } from './database.js';
import type { DB } from './schema.js';

/** The only way to the data of a company. Only for `identity` and jobs: they check who may enter. */
export abstract class CompanyDatabases {
  /** Everything read or written through the result belongs to that company. Costs no connection. */
  abstract open(companyId: string): Database;
}

export class PooledCompanyDatabases implements CompanyDatabases {
  private readonly pool: Pool;

  constructor(connectionString: string, maxConnections?: number) {
    this.pool = openPool(connectionString, maxConnections);
  }

  open(companyId: string): Database {
    // Connections are shared by all companies, so each one is told its company every time it is
    // taken from the pool, before anything else can run on it.
    const connect = async (): Promise<PoolClient> => {
      const client = await this.pool.connect();
      try {
        await client.query(`SELECT set_config('app.company_id', $1, false)`, [companyId]);
        return client;
      } catch (error) {
        client.release(true);
        throw error;
      }
    };
    const pool = { connect, end: () => Promise.resolve(), options: this.pool.options };
    return new Kysely<DB>({ dialect: new PostgresDialect({ pool }) });
  }

  destroy() {
    return this.pool.end();
  }
}
