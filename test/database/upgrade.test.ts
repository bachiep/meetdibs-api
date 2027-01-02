import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { verifyPassword } from '../../src/identity/password.js';
import { migrate } from '../../src/platform/database/migrate.js';
import { createTestDatabase } from '../support/database.js';
import { addMeeting } from '../support/meetings.js';
import { connectBeforeAccounts } from '../support/old-people.js';
import { PASSWORD } from '../support/people.js';
import { addRoom } from '../support/rooms.js';

const COMPANY = '00000000-0000-7000-8000-000000000001';

describe('AC-KT19-09 expanding an existing installation', () => {
  const tokenHash = randomBytes(32);
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: Awaited<ReturnType<typeof connectBeforeAccounts>>;
  let app: typeof owner;
  let organizer: { id: string; email: string };
  let anonymous: string;
  let roomId: string;
  let meetingId: string;

  beforeAll(async () => {
    database = await createTestDatabase('template0');
    const url = database.url('meetdibs_owner');
    await migrate(url, { target: '0007_equipment_booking_start' });
    owner = await connectBeforeAccounts(url);
    const { db } = owner;
    organizer = await owner.addUser({ roles: ['ORGANIZER'] });
    anonymous = (await owner.addUser({ status: 'INACTIVE', password: false })).id;
    await db.query('UPDATE users SET anonymized_at = now() WHERE id = $1', [anonymous]);
    await db.query(
      "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')",
      [organizer.id, tokenHash],
    );
    roomId = (await addRoom(db, { name: 'A', capacity: 6 })).id;
    meetingId = await addMeeting(db, {
      organizerId: organizer.id,
      roomId,
      start: '2027-01-04 09:00',
      end: '2027-01-04 10:00',
      expected: 5,
    });
    expect(await migrate(url, { target: '0008_companies' })).toEqual(['0008_companies']);
    app = await connectBeforeAccounts(database.url('meetdibs_app'));
  });

  afterAll(async () => {
    await app?.db.end();
    await owner?.db.end();
    await database?.drop();
  });

  it('TC-N1-19 keeps the original user, credentials, session and room booking', async () => {
    const { rows } = await app.db.query<{ password_hash: string; company_id: string }>(
      `SELECT c.password_hash, u.company_id FROM users u
       JOIN user_credentials c ON c.user_id = u.id JOIN sessions s ON s.user_id = u.id
       JOIN meetings m ON m.organizer_id = u.id JOIN room_bookings b ON b.meeting_id = m.id
       WHERE u.id = $1 AND m.id = $2 AND b.room_id = $3 AND s.token_hash = $4
         AND m.company_id = u.company_id AND b.company_id = u.company_id`,
      [organizer.id, meetingId, roomId, tokenHash],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.company_id).toBe(COMPANY);
    expect(await verifyPassword(PASSWORD, rows[0]!.password_hash)).toBe(true);
  });

  it('TC-N1-19 creates accounts only for identifiable people, with case-insensitive email', async () => {
    const { db } = owner;
    const users = await db.query(
      `SELECT u.id, a.email FROM users u LEFT JOIN accounts a ON a.id = u.account_id
       WHERE u.id IN ($1, $2) ORDER BY a.email NULLS LAST`,
      [organizer.id, anonymous],
    );
    expect(users.rows).toEqual([organizer, { id: anonymous, email: null }]);
    expect((await db.query('SELECT email FROM accounts')).rows).toEqual([
      { email: organizer.email },
    ]);
    await expect(
      db.query('INSERT INTO accounts (email) VALUES ($1)', [organizer.email.toUpperCase()]),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('TC-N1-20 lets the old app create a person, change roles and book without company fields', async () => {
    const { db } = app;
    const { id } = await app.addUser({ roles: ['PARTICIPANT'] });
    await db.query('DELETE FROM user_roles WHERE user_id = $1', [id]);
    await db.query(
      "INSERT INTO user_roles (user_id, role_id) SELECT $1, id FROM roles WHERE code = 'ORGANIZER'",
      [id],
    );
    const booking = await addMeeting(db, {
      organizerId: id,
      roomId,
      start: '2027-01-04 10:00',
      end: '2027-01-04 11:00',
      expected: 4,
    });
    const { rows } = await db.query(
      `SELECT u.account_id, u.company_id FROM users u
       JOIN user_roles r ON r.user_id = u.id AND r.company_id = u.company_id
       JOIN meetings m ON m.organizer_id = u.id AND m.company_id = u.company_id
       JOIN room_bookings b ON b.meeting_id = m.id AND b.company_id = u.company_id
       WHERE u.id = $1 AND m.id = $2`,
      [id, booking],
    );
    expect(rows).toEqual([{ company_id: COMPANY, account_id: null }]);
  });

  it('TC-N1-20 supplies one active company without guessing its owner', async () => {
    const { rows } = await owner.db.query(
      'SELECT id, name, status, owner_id, max_users, max_rooms FROM companies',
    );
    expect(rows).toEqual([
      {
        id: COMPANY,
        name: 'Công ty mẫu',
        status: 'ACTIVE',
        owner_id: null,
        max_users: 30,
        max_rooms: 10,
      },
    ]);
    const tables = await owner.db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.columns
       WHERE table_schema = 'public' AND column_name = 'company_id' AND is_nullable = 'NO'
       AND column_default = $1 ORDER BY table_name`,
      [`'${COMPANY}'::uuid`],
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      'audit_logs',
      'departments',
      'equipment',
      'equipment_bookings',
      'equipment_types',
      'house_rules',
      'meeting_participants',
      'meetings',
      'notifications',
      'room_bookings',
      'rooms',
      'user_roles',
      'users',
    ]);
  });

  it.each(['accounts', 'companies'])('keeps %s private from the old app', async (table) => {
    await expect(app.db.query(`SELECT id FROM ${table}`)).rejects.toMatchObject({ code: '42501' });
  });
});

/** Everything `0009` may touch: the structure, who may do what, and the number of rows. */
async function snapshot(url: string) {
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    const read = async (sql: string) => (await db.query<Record<string, unknown>>(sql)).rows;
    const structure = {
      columns: await read(`SELECT table_name, column_name, column_default, is_nullable
        FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`),
      constraints:
        await read(`SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def
        FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`),
      indexes: await read(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`,
      ),
      policies: await read(
        `SELECT tablename, policyname, roles::text, qual FROM pg_policies ORDER BY 1, 2`,
      ),
      access: await read(`SELECT relname, relrowsecurity, relacl::text FROM pg_class
        WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`),
      migrations: await read('SELECT name FROM kysely_migration ORDER BY 1'),
    };
    const tables = await read(`SELECT tablename AS name FROM pg_tables
      WHERE schemaname = 'public' AND tablename NOT LIKE 'kysely%' ORDER BY 1`);
    const rows: Record<string, number> = {};
    for (const { name } of tables as { name: string }[]) {
      rows[name] = (await db.query(`SELECT FROM ${name}`)).rowCount!;
    }
    return { structure, rows };
  } finally {
    await db.end();
  }
}

describe('separating the companies of an existing installation', () => {
  const people = {} as Record<
    'an' | 'chi' | 'locked' | 'organizer' | 'anonymous' | 'late',
    { id: string; email: string }
  >;
  let filled: Awaited<ReturnType<typeof createTestDatabase>>;
  let copy: typeof filled;
  let url: string;

  beforeAll(async () => {
    filled = await createTestDatabase('template0');
    await migrate(filled.url('meetdibs_owner'), {
      target: '0007_equipment_booking_start',
    });
    const old = await connectBeforeAccounts(filled.url('meetdibs_owner'));
    const { db } = old;
    people.an = await old.addUser({ roles: ['ADMIN'] });
    people.chi = await old.addUser({ roles: ['ADMIN'] });
    people.locked = await old.addUser({ roles: ['ADMIN'], status: 'LOCKED' });
    people.organizer = await old.addUser({ roles: ['ORGANIZER'] });
    people.anonymous = await old.addUser({ status: 'INACTIVE', password: false });
    await db.query('UPDATE users SET anonymized_at = now() WHERE id = $1', [people.anonymous.id]);
    await db.query(
      "INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')",
      [people.organizer.id, randomBytes(32)],
    );
    const room = await addRoom(db, { name: 'Hoa Mai', capacity: 8 });
    await addMeeting(db, {
      organizerId: people.organizer.id,
      roomId: room.id,
      start: '2027-01-04 09:00',
      end: '2027-01-04 10:00',
      expected: 5,
      guests: [{ id: people.an.id, response: 'ACCEPTED' }],
    });
    await migrate(filled.url('meetdibs_owner'), { target: '0008_companies' });
    // The code before keeps running between the two steps and knows nothing about accounts.
    people.late = await old.addUser({ roles: ['PARTICIPANT'] });
    await db.end();
  });
  afterAll(() => filled?.drop());

  beforeEach(async () => {
    copy = await createTestDatabase(filled.name);
    url = copy.url('meetdibs_owner');
  });
  afterEach(() => copy.drop());

  const query = async (sql: string, values: unknown[] = []) => {
    const db = new Client({ connectionString: url });
    await db.connect();
    try {
      return (await db.query<Record<string, unknown>>(sql, values)).rows;
    } finally {
      await db.end();
    }
  };

  it('TC-N1-19 loses no row, keeps every password and ends every session', async () => {
    const before = await snapshot(url);
    await migrate(url, { firstOwnerEmail: people.an.email });
    const after = await snapshot(url);
    expect(before.rows.sessions).toBe(1);
    expect(after.rows).toEqual({
      ...before.rows,
      sessions: 0,
      account_emails: 0,
      account_tokens: 0,
      invitation_requests: 0,
      invitations: 0,
      privacy_consents: 0,
      accounts: before.rows.accounts! + 1,
    });

    const rows = await query(
      `SELECT u.id, a.email, c.password_hash FROM users u
       LEFT JOIN accounts a ON a.id = u.account_id
       LEFT JOIN user_credentials c ON c.account_id = a.id`,
    );
    expect(rows).toHaveLength(6);
    for (const { id, email } of Object.values(people)) {
      const row = rows.find((found) => found.id === id)!;
      if (id === people.anonymous.id) {
        expect(row).toMatchObject({ email: null, password_hash: null });
      } else {
        expect(row.email).toBe(email);
        expect(await verifyPassword(PASSWORD, row.password_hash as string)).toBe(true);
      }
    }
  });

  it('TC-N1-21 changes nothing at all when the last statement fails', async () => {
    // The last statement creates this policy, so it finds the name already taken.
    await query('CREATE POLICY company ON house_rules');
    const before = await snapshot(url);
    await expect(migrate(url, { firstOwnerEmail: people.an.email })).rejects.toThrow('0009');
    expect(await snapshot(url)).toEqual(before);
  });

  it.each([
    ['nobody is named', () => undefined, 'FIRST_OWNER_EMAIL is not set'],
    ['the name is blank', () => '  ', 'FIRST_OWNER_EMAIL is not set'],
    ['nobody has the email', () => 'nobody@example.test', 'does not belong to anyone'],
    ['the person only books', () => people.organizer.email, 'is not an administrator'],
    ['the administrator is locked', () => people.locked.email, 'is not active'],
  ])('TC-N1-25 stops, says why and changes nothing when %s', async (_, email, reason) => {
    const before = await snapshot(url);
    const firstOwnerEmail = email();
    const error: unknown = await migrate(url, { firstOwnerEmail }).catch(
      (thrown: unknown) => thrown,
    );
    // What the command prints, with every field of the database error.
    const printed = inspect(error, { depth: 10 });
    expect(printed).toContain(reason);
    if (firstOwnerEmail?.trim()) expect(printed).not.toContain(firstOwnerEmail);
    expect(await snapshot(url)).toEqual(before);
  });

  it('TC-N1-26 makes the named administrator the owner, however the email is typed', async () => {
    await migrate(url, { firstOwnerEmail: ` ${people.an.email.toUpperCase()} ` });
    expect(await query('SELECT id, owner_id FROM companies')).toEqual([
      { id: COMPANY, owner_id: people.an.id },
    ]);
    const admins = await query(
      `SELECT ur.user_id FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.code = 'ADMIN'`,
    );
    expect(admins.map((row) => row.user_id).sort()).toEqual(
      [people.an.id, people.chi.id, people.locked.id].sort(),
    );
  });

  it('TC-N1-27 leaves no company behind on an empty installation', async () => {
    const empty = await createTestDatabase('template0');
    try {
      await migrate(empty.url('meetdibs_owner'));
      const { rows } = await snapshot(empty.url('meetdibs_owner'));
      expect(rows).toMatchObject({ companies: 0, equipment_types: 0, house_rules: 0 });
      expect(rows).toMatchObject({ roles: 3, cancel_reasons: 5 });
    } finally {
      await empty.drop();
    }
  });
});
