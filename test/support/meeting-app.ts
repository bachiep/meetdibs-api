import type { Client } from 'pg';
import { expect } from 'vitest';
import type { Mailer } from '../../src/notification/mailer.js';
import { insertSession } from '../../src/identity/sessions.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp, WEB } from './app.js';
import { addMeeting } from './meetings.js';
import { connectOwner, type Role } from './people.js';
import { addDevice, addSharedRooms } from './rooms.js';

export interface Person {
  id: string;
  accountId: string;
  cookie: string;
}
export interface Failure {
  code: string;
  details: { fields?: { path: string; reason: string }[]; [key: string]: unknown };
}

/** Times are Vietnam time; a time without a day is on D, 29/12/2026. */
export const at = (time: string) =>
  `${time.includes(' ') ? time.replace(' ', 'T') : `2026-12-29T${time}`}${time.split(':').length > 2 ? '' : ':00'}+07:00`;
export const iso = (time: string) => new Date(at(time)).toISOString();

const PEOPLE = {
  an: ['ADMIN', 'An'],
  binh: ['ORGANIZER', 'Bình'],
  dung: ['ORGANIZER', 'Dũng'],
  chi: ['PARTICIPANT', 'Chi'],
} as const;

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** The app with the people, rooms and devices that the test cases about meetings share. */
export async function startMeetingApp(env: Record<string, string> = {}, mailer?: Mailer) {
  let now = new Date(at('2026-12-28 14:03'));
  const running = await startApp({ clock: { now: () => now }, env, ...(mailer && { mailer }) });
  const owner = await connectOwner(running.database.url('meetdibs_owner'));

  const signIn = async (role: Role, fullName: string): Promise<Person> => {
    const { id, accountId } = await owner.addUser({ roles: [role], fullName, password: false });
    const token = await insertSession(running.app.get(PlatformDatabase), accountId, now);
    return { id, accountId, cookie: `session=${token}` };
  };
  const people = {} as Record<keyof typeof PEOPLE, Person>;
  for (const [key, [role, name]] of Object.entries(PEOPLE)) {
    people[key as keyof typeof PEOPLE] = await signIn(role, name);
  }

  const send = (method: Method, path: string, person: Person, body?: object) =>
    api(running.server)
      [method](`/api/v1/${path}`)
      .set({ Origin: WEB, Cookie: person.cookie })
      .send(body);
  const ok = async (method: Method, path: string, person: Person, body?: object) => {
    const response = await send(method, path, person, body);
    expect(response.body).not.toHaveProperty('requestId'); // only errors have one
    expect(response.status).toBeLessThan(300);
    return response.body as unknown;
  };
  const refused = async (method: Method, path: string, person: Person, body?: object) => {
    const response = await send(method, path, person, body);
    expect(response.status).toBeGreaterThanOrEqual(400);
    return { status: response.status, ...(response.body as Failure) };
  };

  return {
    ...running,
    owner,
    people,
    signIn,
    send,
    ok,
    refused,
    setNow: (time: string) => void (now = new Date(at(time))),
    setTime: (time: Date) => void (now = time),
    stop: async () => {
      await owner.db.end();
      await running.stop();
    },
  };
}
export type MeetingApp = Awaited<ReturnType<typeof startMeetingApp>>;

/** Rooms, W1, W2, P1, and M1: Bình in Hoa Mai on D at 09:00–10:00, with W1, Chi and Dũng invited. */
export async function addM1({ owner: { db }, people }: MeetingApp, more: object = {}) {
  await db.query('TRUNCATE rooms, equipment, meetings, notifications, audit_logs CASCADE');
  const rooms = await addSharedRooms(db);
  const w1 = await addDevice(db, { type: 'Webcam', code: 'W1' });
  const w2 = await addDevice(db, { type: 'Webcam', code: 'W2' });
  const p1 = await addDevice(db, { type: 'Máy chiếu', code: 'P1' });
  const { rows } = await db.query<{ id: string; name: string }>(
    'SELECT id, name FROM equipment_types',
  );
  const m1 = await addMeeting(db, {
    organizerId: people.binh.id,
    roomId: rooms.hoaMai.id,
    title: 'M1',
    start: '2026-12-29 09:00',
    end: '2026-12-29 10:00',
    expected: 6,
    deviceIds: [w1],
    guests: [
      { id: people.chi.id, response: 'ACCEPTED' },
      { id: people.dung.id, response: 'DECLINED' },
    ],
    ...more,
  });
  const typeIds = new Map(rows.map(({ id, name }) => [name, id]));
  const need = (type: string, count = 1) => ({ typeId: typeIds.get(type)!, count });
  return { rooms, devices: { w1, w2, p1 }, need, m1 };
}

/** Everything a change to a meeting may write, to see that nothing moved. */
export async function everything(db: Client) {
  const found: Record<string, string[]> = {};
  for (const table of [
    'meetings',
    'room_bookings',
    'equipment_bookings',
    'meeting_participants',
    'notifications',
    'audit_logs',
  ]) {
    const { rows } = await db.query<{ row: string }>(
      `SELECT to_jsonb(t)::text AS row FROM ${table} AS t ORDER BY 1`,
    );
    found[table] = rows.map(({ row }) => row);
  }
  return found;
}

/** Who was told what, by first name. */
export async function told(db: Client) {
  const { rows } = await db.query<{ who: string; type: string; payload: Record<string, unknown> }>(
    `SELECT u.full_name AS who, n.type, n.payload FROM notifications n
     JOIN users u ON u.id = n.user_id ORDER BY u.full_name, n.type, n.created_at`,
  );
  return rows;
}

export async function audited(db: Client) {
  const { rows } = await db.query<{ actor_id: string; action: string; details: object }>(
    'SELECT actor_id, action, target_id, details FROM audit_logs ORDER BY id',
  );
  return rows;
}

/** Makes every write to one table fail while `check` runs. */
export async function whileBroken(
  db: Client,
  event: string,
  table: string,
  check: () => Promise<void>,
) {
  await db.query(`
    CREATE FUNCTION break_down() RETURNS trigger LANGUAGE plpgsql AS
      $$ BEGIN RAISE EXCEPTION 'broken on purpose'; END $$;
    CREATE TRIGGER break_down AFTER ${event} ON ${table} EXECUTE FUNCTION break_down()`);
  try {
    await check();
  } finally {
    await db.query('DROP FUNCTION break_down CASCADE');
  }
}
