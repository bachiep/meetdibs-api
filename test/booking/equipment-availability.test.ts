import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { EquipmentAvailability } from '../../src/booking/equipment-availability.js';
import { insertSession } from '../../src/identity/sessions.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp } from '../support/app.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, type Role } from '../support/people.js';
import { addDevice, addSharedRooms } from '../support/rooms.js';

describe('US-13 which devices are free', () => {
  const now = new Date('2026-12-28T14:03:00+07:00');
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let an: string;
  let binh: { id: string; cookie: string };
  let chi: string;

  const signIn = async (role: Role, fullName: string) => {
    const { id, accountId, email } = await owner.addUser({
      roles: [role],
      fullName,
      password: false,
    });
    const token = await insertSession(running.app.get(PlatformDatabase), accountId, now);
    return { id, email, cookie: `session=${token}` };
  };
  /** Times are Vietnam time on D, 29/12/2026. */
  const ask = (start: string, end: string, cookie: string, more: object = {}) =>
    api(running.server)
      .get('/api/v1/equipment/availability')
      .query({
        startAt: `2026-12-29T${start}:00+07:00`,
        endAt: `2026-12-29T${end}:00+07:00`,
        ...more,
      })
      .set('Cookie', cookie);
  const see = async (start: string, end: string, cookie: string) => {
    const response = await ask(start, end, cookie).expect(200);
    expect(response.body).toEqual(EquipmentAvailability.parse(response.body));
    const { types, devices } = response.body as EquipmentAvailability;
    return {
      free: Object.fromEntries(types.map(({ name, free }) => [name, free])),
      devices: devices?.map(({ assetCode, state }) => `${assetCode} ${state}`) ?? null,
    };
  };

  let email: string;
  let m1: string;
  beforeAll(async () => {
    running = await startApp({ clock: { now: () => now } });
    owner = await connectOwner(running.database.url('meetdibs_owner'));
    an = (await signIn('ADMIN', 'An')).cookie;
    chi = (await signIn('PARTICIPANT', 'Chi')).cookie;
    ({ email, ...binh } = await signIn('ORGANIZER', 'Bình Tổ Chức'));
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    await owner.db.query('TRUNCATE rooms, equipment, meetings CASCADE');
    const rooms = await addSharedRooms(owner.db);
    const w1 = await addDevice(owner.db, { type: 'Webcam', code: 'W1' });
    await addDevice(owner.db, { type: 'Webcam', code: 'W2' });
    await addDevice(owner.db, { type: 'Máy chiếu', code: 'P1' });
    m1 = await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaMai.id,
      title: 'Bàn chuyện mật',
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 6,
      deviceIds: [w1],
    });
  });

  it('TC-4-27 AC-US02-01 counts what the meeting being changed holds as free, for its owner', async () => {
    const own = { excludeMeetingId: m1 };
    for (const cookie of [binh.cookie, an]) {
      const response = await ask('09:30', '10:30', cookie, own).expect(200);
      const { types } = response.body as EquipmentAvailability;
      expect(types.find(({ name }) => name === 'Webcam')?.free).toBe(2);
    }
    await ask('09:30', '10:30', chi, own).expect(404);
  });

  it('TC-3-39 AC-US13-01 counts by type, and shows each device to administrators only', async () => {
    const forChi = await see('09:00', '10:00', chi);
    expect(forChi.free).toMatchObject({ Webcam: 1, 'Máy chiếu': 1, 'Màn hình TV': 0 });
    expect(forChi.devices).toBeNull();

    const forAn = await see('09:00', '10:00', an);
    expect(forAn.free).toEqual(forChi.free);
    expect(forAn.devices).toEqual(['P1 FREE', 'W1 BOOKED', 'W2 FREE']);
  });

  it('TC-3-39 AC-US13-01 leaves out what cannot be lent', async () => {
    await addDevice(owner.db, { type: 'Webcam', code: 'W3', status: 'MAINTENANCE' });
    await addDevice(owner.db, { type: 'Webcam', code: 'W4', status: 'INACTIVE' });
    // Booked, then sent to maintenance: it cannot be lent, whoever booked it.
    await owner.db.query(`UPDATE equipment SET status = 'MAINTENANCE' WHERE asset_code = 'W1'`);
    const { free, devices } = await see('09:00', '10:00', an);
    expect(free).toMatchObject({ Webcam: 1 });
    expect(devices).toEqual(['P1 FREE', 'W1 MAINTENANCE', 'W2 FREE', 'W3 MAINTENANCE']);
  });

  it('TC-3-40 AC-US13-02 frees a device at the very end of its meeting', async () => {
    expect((await see('10:00', '11:00', chi)).free).toMatchObject({ Webcam: 2 });
    expect((await see('09:45', '10:45', chi)).free).toMatchObject({ Webcam: 1 });
  });

  it('TC-3-41 AC-US13-03 never says who holds a device, or for what', async () => {
    for (const cookie of [an, binh.cookie, chi]) {
      const { text } = await ask('09:00', '10:00', cookie).expect(200);
      expect(text).toContain('Webcam');
      for (const secret of ['Bình Tổ Chức', email, binh.id, 'Bàn chuyện mật']) {
        expect(text).not.toContain(secret);
      }
    }
  });

  it('refuses a time that cannot be booked', async () => {
    const response = await ask('10:00', '09:00', chi).expect(400);
    expect(response.body).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { fields: [{ path: 'endAt', reason: 'TOO_SHORT' }] },
    });
  });
});
