import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, EMPTY } from '../support/database.js';

/** Tables that belong to no company. A new one must be added here on purpose. */
const SHARED = [
  'account_emails',
  'account_tokens',
  'accounts',
  'cancel_reasons',
  'companies',
  'privacy_consents',
  'roles',
  'sessions',
  'user_credentials',
];
/** The only tables with company data that `meetdibs_platform` may touch. */
const PLATFORM = [
  'audit_logs',
  'companies',
  'equipment_types',
  'house_rules',
  'invitation_requests',
  'invitations',
  'user_roles',
  'users',
];
/** Unique across all companies on purpose. */
const GLOBAL_KEYS = [
  'invitations_token_hash_key', // the link alone must tell which invitation it is
  'rooms_check_in_code_key', // the QR code alone must tell which room it is
  // These start from a person or a meeting, which already belongs to one company.
  'equipment_bookings_meeting_equipment_key',
  'meeting_participants_pkey',
  'room_bookings_meeting_key',
  'user_roles_pkey',
];
/** Says what `target_type` names, so no foreign key can check it. */
const LOOSE_COLUMNS = ['audit_logs.target_id'];

const OWN_COMPANY = `(company_id = (current_setting('app.company_id'::text))::uuid)`;

/** Every place where the data of one company could reach another. */
async function findGaps(db: Client): Promise<string[]> {
  const read = async <T>(sql: string, values: unknown[] = []) =>
    (await db.query(sql, values)).rows as T[];
  const gaps: string[] = [];

  const tables = await read<{ name: string; secured: boolean; column: string | null }>(
    `SELECT c.relname AS name, c.relrowsecurity AS secured,
            CASE WHEN a.attnotnull THEN pg_get_expr(d.adbin, d.adrelid) END AS column
     FROM pg_class c
     LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'company_id'
     LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
       AND c.relname NOT LIKE 'kysely%' AND c.relname <> ALL ($1)`,
    [SHARED],
  );
  for (const { name, secured, column } of tables) {
    if (column !== `(current_setting('app.company_id'::text))::uuid`) {
      gaps.push(`${name}: company_id`);
    }
    if (!secured) gaps.push(`${name}: row level security`);
  }

  const policies = await read<{ name: string; roles: string; rule: string; check: string | null }>(
    `SELECT tablename AS name, roles::text, permissive || ' ' || cmd || ' ' || qual AS rule,
            with_check AS check FROM pg_policies`,
  );
  for (const { name } of tables) {
    const own = policies.filter((p) => p.name === name && p.roles === '{meetdibs_app}');
    if (own.length !== 1 || own[0]!.rule !== `PERMISSIVE ALL ${OWN_COMPANY}` || own[0]!.check) {
      gaps.push(`${name}: policy`);
    }
  }
  for (const { name, roles } of policies) {
    const known =
      roles === '{meetdibs_app}' || (roles === '{meetdibs_platform}' && PLATFORM.includes(name));
    if (!known) gaps.push(`${name}: policy for ${roles}`);
  }

  const names = tables.map((table) => table.name);
  const unchecked = await read<{ column: string }>(
    `SELECT c.relname || '.' || a.attname AS column
     FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
     WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY ($1)
       AND a.atttypid = 'uuid'::regtype AND a.attname <> 'id' AND NOT EXISTS (
         SELECT 1 FROM pg_constraint k JOIN pg_class target ON target.oid = k.confrelid
         WHERE k.conrelid = c.oid AND k.contype = 'f' AND a.attnum = ANY (k.conkey)
           -- A key to a company's table counts only when it carries the company along.
           AND (target.relname <> ALL ($1) OR EXISTS (
             SELECT 1 FROM unnest(k.conkey, k.confkey) AS pair (here, there)
             JOIN pg_attribute h ON h.attrelid = k.conrelid AND h.attnum = pair.here
             JOIN pg_attribute t ON t.attrelid = k.confrelid AND t.attnum = pair.there
             WHERE h.attname = 'company_id' AND t.attname = 'company_id')))
     ORDER BY 1`,
    [names],
  );
  for (const { column } of unchecked) {
    if (!LOOSE_COLUMNS.includes(column)) gaps.push(`${column}: foreign key`);
  }

  const keys = await read<{ table: string; key: string }>(
    `SELECT i.indrelid::regclass::text AS table, i.indexrelid::regclass::text AS key
     FROM pg_index i JOIN pg_class c ON c.oid = i.indrelid
     WHERE i.indisunique AND c.relnamespace = 'public'::regnamespace AND c.relname = ANY ($1)
       AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid = c.oid
         AND a.attnum = ANY (i.indkey) AND a.attname = 'company_id')
       AND pg_get_indexdef(i.indexrelid) NOT LIKE '%(id)'
     ORDER BY 2`,
    [names],
  );
  for (const { table, key } of keys) {
    if (!GLOBAL_KEYS.includes(key)) gaps.push(`${table}: unique key ${key}`);
  }
  return gaps;
}

describe('TR-32 the database keeps companies apart', () => {
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: Client;
  beforeAll(async () => {
    database = await createTestDatabase(EMPTY);
    owner = new Client({ connectionString: database.url('meetdibs_owner') });
    await owner.connect();
  });
  afterAll(async () => {
    await owner?.end();
    await database?.drop();
  });

  it('TC-N1-23 has no table without its company, policy and foreign keys', async () => {
    expect(await findGaps(owner)).toEqual([]);
  });

  it.each([
    ['DROP POLICY company ON rooms', 'rooms: policy'],
    ['ALTER TABLE rooms DISABLE ROW LEVEL SECURITY', 'rooms: row level security'],
    [
      'ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_room_id_fkey',
      'room_bookings.room_id: foreign key',
    ],
    [
      `ALTER TABLE room_bookings DROP CONSTRAINT room_bookings_room_id_fkey,
       ADD CONSTRAINT room_bookings_room_id_fkey FOREIGN KEY (room_id) REFERENCES rooms (id)`,
      'room_bookings.room_id: foreign key',
    ],
    ['CREATE UNIQUE INDEX wide ON rooms (lower(name))', 'rooms: unique key wide'],
    [
      'CREATE POLICY open ON meetings TO meetdibs_platform USING (true)',
      'meetings: policy for {meetdibs_platform}',
    ],
  ])('TC-N1-23 notices: %s', async (statement, gap) => {
    await owner.query('BEGIN');
    await owner.query(statement);
    expect(await findGaps(owner)).toEqual([gap]);
    await owner.query('ROLLBACK');
  });

  it('gives neither runtime account a way around the policies', async () => {
    const { rows } = await owner.query(
      `SELECT r.rolname FROM pg_roles r WHERE r.rolname IN ('meetdibs_app', 'meetdibs_platform')
         AND NOT r.rolsuper AND NOT r.rolbypassrls AND NOT r.rolcreaterole
         AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.relowner = r.oid)
         AND NOT EXISTS (SELECT 1 FROM pg_auth_members m WHERE m.member = r.oid) ORDER BY 1`,
    );
    expect(rows).toEqual([{ rolname: 'meetdibs_app' }, { rolname: 'meetdibs_platform' }]);
  });
});
