import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { describe, expect, it, onTestFinished } from 'vitest';
import { RoomReleaseJob } from '../../src/booking/room-release-job.js';
import { createCompany } from '../../src/catalog/create-company.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { Heartbeat } from '../../src/platform/heartbeat.js';
import { startApp } from '../support/app.js';
import { COMPANY, COMPANY_OWNER } from '../support/company.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner } from '../support/people.js';
import { addRoom } from '../support/rooms.js';

const time = (text: string) => new Date(`2026-12-29T${text}:00+07:00`);

async function start(env: Record<string, string> = {}) {
  let now = time('14:15');
  const running = await startApp({ clock: { now: () => now }, env });
  onTestFinished(running.stop);
  return { ...running, setNow: (text: string) => void (now = time(text)) };
}

describe('KT-04 the job that gives rooms back', () => {
  it('TC-5-26 AC-KT04-01 AC-KT19-01 goes on after a meeting or a company that fails', async () => {
    const { app, database, logger } = await start();
    const url = database.url('meetdibs_owner');
    const accountId = randomUUID();
    const email = 'giang@example.test';
    const { id: other, ownerId } = await app
      .get(PlatformDatabase)
      .transaction()
      .execute(async (trx) => {
        await trx.insertInto('accounts').values({ id: accountId, email }).execute();
        return createCompany(trx, {
          name: 'Bến Thành',
          owner: { accountId, email, fullName: 'Giang' },
        });
      });
    const [first, second] = [await connectOwner(url), await connectOwner(url, other)];
    onTestFinished(async () => {
      await Promise.all([first.db.end(), second.db.end()]);
    });
    const late = async ({ db }: typeof first, organizerId: string, name: string) =>
      addMeeting(db, {
        organizerId,
        roomId: (await addRoom(db, { name, capacity: 8 })).id,
        title: 'Họp kín',
        start: '2026-12-29 14:00',
        end: '2026-12-29 15:00',
        expected: 2,
      });
    const broken = await late(first, COMPANY_OWNER, 'Hoa Lan');
    const beside = await late(first, COMPANY_OWNER, 'Hoa Mai');
    const elsewhere = await late(second, ownerId, 'Hoa Lan');
    await first.db.query(`
      CREATE FUNCTION break_down() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'Họp kín'; END $$;
      CREATE TRIGGER break_down BEFORE UPDATE ON room_bookings
        FOR EACH ROW WHEN (NEW.meeting_id = '${broken}') EXECUTE FUNCTION break_down()`);

    for (let minute = 14 * 60; minute <= 14 * 60 + 15; minute++) {
      const text = `14:${String(minute % 60).padStart(2, '0')}`;
      app.get(Heartbeat).beat(time(text));
    }
    await app.get(RoomReleaseJob).run();

    const statuses = async ({ db }: typeof first, company: string) => {
      const { rows } = await db.query<{ id: string; status: string }>(
        'SELECT meeting_id AS id, status FROM room_bookings WHERE company_id = $1',
        [company],
      );
      return Object.fromEntries(rows.map(({ id, status }) => [id, status]));
    };
    expect(await statuses(first, COMPANY)).toEqual({ [broken]: 'CONFIRMED', [beside]: 'NO_SHOW' });
    expect(await statuses(second, other)).toEqual({ [elsewhere]: 'NO_SHOW' });
    const log = logger.lines.join('\n');
    expect(log).toContain(broken);
    expect(log).not.toMatch(/Họp kín|Hoa Lan|Giang/);
  });

  it('TC-5-27 is not ready when no run has finished for three minutes', async () => {
    const { app, server, setNow } = await start({ RUN_JOBS: 'true' });
    await app.get(RoomReleaseJob).run(); // the one that began with the app
    const ready = async () => (await request(server).get('/health/ready')).status;
    expect(await ready()).toBe(200);
    setNow('14:17');
    expect(await ready()).toBe(200);
    setNow('14:19');
    expect(await ready()).toBe(503);
  });
});
