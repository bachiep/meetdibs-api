import { CompiledQuery, Kysely, PostgresDialect, sql } from 'kysely';
import { Migrator, type Migration } from 'kysely/migration';
import { readdir, readFile } from 'node:fs/promises';
import { Pool } from 'pg';

// Same depth from src/ and dist/, so one path serves tests and the build.
const FOLDER = new URL('../../../migrations/', import.meta.url);

async function readMigrations() {
  const migrations: Record<string, Migration> = {};
  for (const file of await readdir(FOLDER)) {
    if (!file.endsWith('.sql')) continue;
    const text = await readFile(new URL(file, FOLDER), 'utf8');
    migrations[file.slice(0, -'.sql'.length)] = {
      up: async (db) => {
        await sql.raw(text).execute(db);
      },
    };
  }
  return migrations;
}

interface Options {
  /** Upgrade tests pin an intermediate version. The CLI always applies every pending migration. */
  target?: string;
  /** Who owns the company that `0009` makes of an installation already in use. */
  firstOwnerEmail?: string | undefined;
}

export async function migrate(
  connectionString: string,
  { target, firstOwnerEmail = '' }: Options = {},
): Promise<string[]> {
  const db = new Kysely<unknown>({
    dialect: new PostgresDialect({
      pool: new Pool({ connectionString, max: 1 }),
      // Read by `0009`. A setting keeps the address out of the migration file.
      onCreateConnection: async (connection) => {
        await connection.executeQuery(
          CompiledQuery.raw(`SELECT set_config('app.first_owner_email', $1, false)`, [
            firstOwnerEmail,
          ]),
        );
      },
    }),
  });
  try {
    const migrator = new Migrator({ db, provider: { getMigrations: readMigrations } });
    const { error, results = [] } = await (target
      ? migrator.migrateTo(target)
      : migrator.migrateToLatest());
    if (error) {
      const failed = results.find((result) => result.status === 'Error')?.migrationName;
      throw new Error(`Migration failed: ${failed ?? 'before the first file'}`, { cause: error });
    }
    return results.map((result) => result.migrationName);
  } finally {
    await db.destroy();
  }
}
