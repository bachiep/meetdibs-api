import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyPassword } from '../../src/identity/password.js';
import { migrate } from '../../src/platform/database/migrate.js';
import { createTestDatabase } from '../support/database.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, PASSWORD } from '../support/people.js';
import { addRoom } from '../support/rooms.js';

const COMPANY = '00000000-0000-7000-8000-000000000001';

describe('AC-KT19-09 expanding an existing installation', () => {
  const tokenHash = randomBytes(32);
  let database: Awaited<ReturnType<typeof createTestDatabase>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let app: typeof owner;
  let organizer: { id: string; email: string };
  let anonymous: string;
  let roomId: string;
  let meetingId: string;

  beforeAll(async () => {
    database = await createTestDatabase('template0');
    const url = database.url('meetdibs_owner');
    await migrate(url, '0007_equipment_booking_start');
    owner = await connectOwner(url);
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
    expect(await migrate(url, '0008_companies')).toEqual(['0008_companies']);
    app = await connectOwner(database.url('meetdibs_app'));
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
