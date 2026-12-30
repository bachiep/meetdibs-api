import { Kysely, PostgresDialect, sql } from 'kysely';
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

/** Upgrade tests pin an intermediate version. The CLI always applies every pending migration. */
export async function migrate(connectionString: string, target?: string): Promise<string[]> {
  const db = new Kysely<unknown>({
    dialect: new PostgresDialect({ pool: new Pool({ connectionString, max: 1 }) }),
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
