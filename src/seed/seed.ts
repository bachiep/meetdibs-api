import { sql, type Transaction } from 'kysely';
import { randomUUID } from 'node:crypto';
import { createCompany } from '../catalog/create-company.js';
import { hashPassword } from '../identity/password.js';
import { grantRoles } from '../identity/roles.js';
import type { CompanyDatabases } from '../platform/database/company-databases.js';
import type { Database } from '../platform/database/database.js';
import type { DB } from '../platform/database/schema.js';
import { COMPANIES, GUIDES, TITLES } from './sample.js';

/** Shared by every sample account. Harmless because sample data is refused in production. */
export const SEED_PASSWORD = 'meetdibs sample data';

const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;
const VIETNAM = '+07:00'; // no daylight saving
const SLOTS = [
  ['08:30', 90],
  ['09:00', 60],
  ['13:30', 60],
  ['15:00', 90],
] as const;

const at = <T>(list: readonly T[], index: number): T => list[index % list.length]!;
const earlier = (a: Date, b: Date) => (a < b ? a : b);
const later = (date: Date, minutes: number) => new Date(date.getTime() + minutes * MINUTE_MS);

/** Weekdays in Vietnam from two weeks ago to two weeks ahead, always including today. */
function sampleDays(now: Date): string[] {
  const today = now.getTime() + 7 * 60 * MINUTE_MS;
  return Array.from({ length: 29 }, (_, i) => i - 14)
    .map((offset) => ({ offset, date: new Date(today + offset * DAY_MS) }))
    .filter(({ offset, date }) => offset === 0 || ![0, 6].includes(date.getUTCDay()))
    .map(({ date }) => date.toISOString().slice(0, 10));
}

interface Databases {
  platform: Database;
  companies: CompanyDatabases;
}

/** Adds sample data to an empty system. Does nothing when it is already there. */
export async function seed(
  { platform, companies }: Databases,
  now: Date,
  nodeEnv: string | undefined,
): Promise<'CREATED' | 'EXISTS'> {
  if (nodeEnv !== 'development' && nodeEnv !== 'test') {
    throw new Error('Sample data is only for NODE_ENV=development or test');
  }
  const passwordHash = await hashPassword(SEED_PASSWORD);
  const made = await platform.transaction().execute((trx) => addCompanies(trx, passwordHash));
  // Each company on its own connection, like the app. One that was interrupted is filled next time.
  return platform.transaction().execute(async (trx) => {
    // One command fills them all. Two could each fill one company and both say that they did it.
    await lockSeed(trx);
    const filled = [];
    for (const { id, sample, accountIds } of made) {
      filled.push(await fillCompany(companies.open(id), sample, accountIds, now));
    }
    return filled.includes(true) ? 'CREATED' : 'EXISTS';
  });
}

type SampleCompany = (typeof COMPANIES)[number];

const lockSeed = (trx: Transaction<DB>) =>
  sql`SELECT pg_advisory_xact_lock(hashtext('meetdibs:seed'))`.execute(trx);

/** Accounts, passwords and both companies with their owners; finds them when they are there. */
async function addCompanies(trx: Transaction<DB>, passwordHash: string) {
  await lockSeed(trx);
  const people = COMPANIES.flatMap((company) => company.people);
  const emails = [...new Set(people.map(({ email }) => email))];
  const readAccounts = async () =>
    new Map(
      (
        await trx
          .selectFrom('accounts')
          .select(['email', 'id'])
          .where('email', 'in', emails)
          .execute()
      ).map(({ email, id }) => [email, id]),
    );

  let accountIds = await readAccounts();
  if (accountIds.size === 0) {
    await trx
      .insertInto('accounts')
      .values(emails.map((email) => ({ email })))
      .execute();
    accountIds = await readAccounts();
    const withPassword = new Set(
      people.filter(({ status }) => status !== 'PENDING').map(({ email }) => email),
    );
    await trx
      .insertInto('user_credentials')
      .values(
        [...withPassword].map((email) => ({
          account_id: accountIds.get(email)!,
          password_hash: passwordHash,
        })),
      )
      .execute();
    for (const {
      name,
      rooms,
      people: [owner],
    } of COMPANIES) {
      const { email, fullName } = owner;
      await createCompany(trx, {
        // Leave room for administrators to try adding rooms in the sample company.
        maxRooms: rooms.length + 10,
        name,
        owner: { accountId: accountIds.get(email)!, email, fullName },
      });
    }
  }
  const found = [];
  for (const sample of COMPANIES) {
    const { id } = await trx
      .selectFrom('companies as c')
      .innerJoin('users as u', 'u.id', 'c.owner_id')
      .select('c.id')
      .where('u.account_id', '=', accountIds.get(sample.people[0].email)!)
      .executeTakeFirstOrThrow();
    found.push({ id, sample, accountIds });
  }
  return found;
}

/** Returns false when the company already has its sample data. */
function fillCompany(
  db: Database,
  sample: SampleCompany,
  accountIds: Map<string, string>,
  now: Date,
): Promise<boolean> {
  return db.transaction().execute(async (trx) => {
    const { owner_id: ownerId } = await trx
      .selectFrom('companies')
      .select('owner_id')
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow();
    if (await trx.selectFrom('rooms').select('id').limit(1).executeTakeFirst()) return false;

    const departments = sample.departments.map((name) => ({ id: randomUUID(), name }));
    await trx.insertInto('departments').values(departments).execute();
    await trx
      .updateTable('users')
      .set({ department_id: departments[0]!.id })
      .where('id', '=', ownerId)
      .execute();

    const people = sample.people.map((person, i) => ({
      id: i === 0 ? ownerId : randomUUID(),
      ...person,
    }));
    await trx
      .insertInto('users')
      .values(
        people.slice(1).map(({ id, email, fullName, status }, i) => ({
          id,
          account_id: accountIds.get(email)!,
          email,
          full_name: fullName,
          department_id: at(departments, i + 1).id,
          status,
          deactivated_at: status === 'INACTIVE' ? now : null,
        })),
      )
      .execute();
    for (const { id, roles } of people.slice(1)) await grantRoles(trx, id, roles, null);

    const rooms = sample.rooms.map((room) => ({ id: randomUUID(), ...room }));
    await trx.insertInto('rooms').values(rooms).execute();

    const types = await trx.selectFrom('equipment_types').select(['id', 'name', 'code']).execute();
    const counts = new Map<string, number>();
    const device = (typeName: string) => {
      const { id, code } = types.find(({ name }) => name === typeName)!;
      const number = (counts.get(code) ?? 0) + 1;
      counts.set(code, number);
      const digits = String(number).padStart(3, '0');
      return {
        id: randomUUID(),
        equipment_type_id: id,
        asset_code: `${code}-${digits}`,
        brand: 'Hãng mẫu',
        model: `${code}-A`,
        serial_number: `MAU-${code}-${digits}`,
      };
    };
    const fixed = sample.fixedEquipment.map(({ type, room }) => ({
      ...device(type),
      fixed_room_id: rooms.find(({ name }) => name === room)!.id,
      name: `${type} phòng ${room}`,
    }));
    const mobile = sample.mobileEquipment.map((type, i) => ({
      ...device(type),
      fixed_room_id: null,
      name: `${type} di động ${i + 1}`,
    }));
    await trx
      .insertInto('equipment')
      .values([...fixed, ...mobile])
      .execute();

    for (const [name, guide] of Object.entries(GUIDES)) {
      await trx.updateTable('equipment_types').set({ guide }).where('name', '=', name).execute();
    }

    const reasons = await trx.selectFrom('cancel_reasons').select('id').orderBy('code').execute();

    const active = people.filter(({ status }) => status === 'ACTIVE');
    const organizers = active.filter(({ roles }) => roles.includes('ORGANIZER'));
    const openRooms = rooms.filter(({ status }) => status === 'ACTIVE');

    const meetings = sampleDays(now)
      .flatMap((day) => SLOTS.map(([time, minutes]) => ({ day, time, minutes })))
      .map(({ day, time, minutes }, i) => {
        // Four in a row share a day, and every company has more than four open rooms and movable
        // devices, so neither is used twice on the same day.
        const start = new Date(`${day}T${time}:00${VIETNAM}`);
        const end = later(start, minutes);
        const organizer = at(organizers, i);
        const room = at(openRooms, i);
        const cancelled = i % 9 === 4;
        const status = cancelled
          ? ('CANCELLED' as const)
          : start > now
            ? ('CONFIRMED' as const)
            : end > now
              ? ('CHECKED_IN' as const)
              : i % 7 === 3
                ? ('NO_SHOW' as const)
                : ('CHECKED_OUT' as const);
        const created = earlier(
          new Date(start.getTime() - 5 * DAY_MS),
          new Date(now.getTime() - DAY_MS),
        );
        const guests = active
          .filter(({ id }) => id !== organizer.id)
          .slice(i % 10)
          .slice(0, Math.min(room.capacity - 1, 2 + (i % 4)));
        return { i, id: randomUUID(), start, end, organizer, room, status, created, guests };
      });

    await trx
      .insertInto('meetings')
      .values(
        meetings.map((m) => ({
          id: m.id,
          organizer_id: m.organizer.id,
          title: at(TITLES, m.i),
          expected_attendees: m.guests.length + 1,
          start_at: m.start,
          end_at: m.end,
          created_at: m.created,
          updated_at: m.created,
          ...(m.status === 'CANCELLED' && {
            status: 'CANCELLED',
            cancel_reason_id: at(reasons, m.i).id,
            cancelled_by: m.organizer.id,
            cancelled_at: later(m.created, 60),
          }),
        })),
      )
      .execute();
    await trx
      .insertInto('meeting_participants')
      .values(
        meetings.flatMap((m) =>
          m.guests.map(({ id }, j) => {
            const response = at(['ACCEPTED', 'ACCEPTED', 'PENDING', 'DECLINED'], m.i + j);
            return {
              meeting_id: m.id,
              user_id: id,
              response,
              invited_at: m.created,
              responded_at: response === 'PENDING' ? null : later(m.created, 30),
            };
          }),
        ),
      )
      .execute();
    await trx
      .insertInto('room_bookings')
      .values(
        meetings.map((m) => {
          const used = m.status === 'CHECKED_IN' || m.status === 'CHECKED_OUT';
          const released = {
            CONFIRMED: null,
            CHECKED_IN: null,
            CHECKED_OUT: m.end,
            NO_SHOW: later(m.start, 15),
            CANCELLED: later(m.created, 60),
          }[m.status];
          return {
            meeting_id: m.id,
            room_id: m.room.id,
            start_at: m.start,
            end_at: m.end,
            status: m.status,
            checked_in_at: used ? m.start : null,
            checked_in_by: used ? m.organizer.id : null,
            checked_out_at: m.status === 'CHECKED_OUT' ? m.end : null,
            released_at: released,
            created_at: m.created,
            updated_at: m.created,
          };
        }),
      )
      .execute();
    await trx
      .insertInto('equipment_bookings')
      .values(
        meetings
          .filter(({ i }) => i % 3 === 0)
          .map((m) => ({
            meeting_id: m.id,
            equipment_id: at(mobile, m.i).id,
            start_at: m.start,
            end_at: m.end,
            status: m.status === 'CONFIRMED' || m.status === 'CHECKED_IN' ? 'RESERVED' : 'RELEASED',
          })),
      )
      .execute();
    return true;
  });
}
