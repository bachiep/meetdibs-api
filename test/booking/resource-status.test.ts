import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startApp, WEB } from '../support/app.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';
import { addDevice, addSharedRooms } from '../support/rooms.js';

interface Upcoming {
  total: number;
  items: { meetingId: string }[];
}

describe('changing the status of rooms and equipment', () => {
  const clock = { now: () => now };
  let now: Date;
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let rooms: Awaited<ReturnType<typeof addSharedRooms>>;
  let an: { id: string; cookie: string };
  let binh: { id: string; cookie: string };
  let w1: string;
  let w2: string;
  let m1: string;

  const signIn = async (role: Role, fullName: string) => {
    const { id, email } = await owner.addUser({ roles: [role], fullName });
    const response = await request(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id, cookie: response.get('Set-Cookie')![0]!.split(';')[0]! };
  };
  const get = (path: string, cookie = an.cookie) =>
    request(running.server).get(`/api/v1/${path}`).set('Cookie', cookie);
  const put = (path: string, body: object, cookie = an.cookie) =>
    request(running.server)
      .put(`/api/v1/${path}`)
      .set('Origin', WEB)
      .set('Cookie', cookie)
      .send(body);
  const affected = async (path: string) => {
    const response = await get(`${path}`).expect(200);
    const { total, items } = response.body as Upcoming;
    expect(items).toHaveLength(total);
    return items.map(({ meetingId }) => meetingId);
  };
  const statusOf = async (table: 'rooms' | 'equipment', id: string) => {
    const { rows } = await owner.db.query<{ status: string }>(
      `SELECT status FROM ${table} WHERE id = $1`,
      [id],
    );
    return rows[0]!.status;
  };
  const schedule = async () =>
    (
      await owner.db.query<object>(
        `SELECT m.*, b.room_id, b.status AS booking FROM meetings m
         JOIN room_bookings b ON b.meeting_id = m.id ORDER BY m.id`,
      )
    ).rows;
  const audit = async () =>
    (
      await owner.db.query<object>(
        'SELECT actor_id, action, target_type, target_id, details FROM audit_logs ORDER BY id',
      )
    ).rows;

  beforeAll(async () => {
    now = new Date('2026-12-28T14:03:00+07:00');
    running = await startApp({ clock });
    owner = await connectOwner(running.database.url('meetdibs_owner'));
    an = await signIn('ADMIN', 'An');
    binh = await signIn('ORGANIZER', 'Bình');
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    now = new Date('2026-12-28T14:03:00+07:00');
    await owner.db.query('TRUNCATE rooms, equipment, meetings, audit_logs CASCADE');
    rooms = await addSharedRooms(owner.db);
    w1 = await addDevice(owner.db, { type: 'Webcam', code: 'W1' });
    w2 = await addDevice(owner.db, { type: 'Webcam', code: 'W2' });
    m1 = await addMeeting(owner.db, {
      title: 'Họp tuần',
      organizerId: binh.id,
      roomId: rooms.hoaMai.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 6,
      deviceIds: [w1],
    });
    await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaSen.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 5,
      status: 'CANCELLED',
      deviceIds: [w2],
    });
  });

  it('TC-2-14 AC-US11-02 lists the meetings and keeps them when a room goes to maintenance', async () => {
    const before = await schedule();
    const response = await get(`rooms/${rooms.hoaMai.id}/upcoming-bookings`).expect(200);
    expect(response.body).toEqual({
      total: 1,
      items: [
        {
          meetingId: m1,
          title: 'Họp tuần',
          organizerName: 'Bình',
          roomName: 'Hoa Mai',
          startAt: '2026-12-29T02:00:00.000Z',
          endAt: '2026-12-29T03:00:00.000Z',
          attendees: 6,
        },
      ],
    });
    const room = await put(`rooms/${rooms.hoaMai.id}/status`, { status: 'MAINTENANCE' });
    expect(room.status).toBe(200);
    expect(room.body).toMatchObject({ id: rooms.hoaMai.id, status: 'MAINTENANCE' });
    expect(await schedule()).toEqual(before);

    await put(`rooms/${rooms.hoaMai.id}/status`, { status: 'ACTIVE' }).expect(200);
    expect(await statusOf('rooms', rooms.hoaMai.id)).toBe('ACTIVE');
  });

  it('TC-2-16 AC-US11-03 lists the meetings that would no longer fit', async () => {
    const path = `rooms/${rooms.hoaMai.id}/upcoming-bookings?overCapacity=`;
    expect(await affected(`${path}6`)).toEqual([]);
    expect(await affected(`${path}5`)).toEqual([m1]);
    await get(`${path}0`).expect(400);
  });

  it('AC-US11-03 counts everyone who has not declined, and the organizer once', async () => {
    const guests = await Promise.all(
      (['PENDING', 'ACCEPTED', 'DECLINED'] as const).map(async (response) => ({
        id: (await owner.addUser({ password: false })).id,
        response,
      })),
    );
    const id = await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaDao.id,
      start: '2026-12-30 09:00',
      end: '2026-12-30 10:00',
      expected: 1,
      guests: [...guests, { id: binh.id, response: 'ACCEPTED' }],
    });
    const path = `rooms/${rooms.hoaDao.id}/upcoming-bookings?overCapacity=`;
    expect(await affected(`${path}2`)).toEqual([id]);
    expect(await affected(`${path}3`)).toEqual([]);
  });

  it('TC-2-17 AC-US11-03 still lets the capacity go down', async () => {
    const before = await schedule();
    await request(running.server)
      .patch(`/api/v1/rooms/${rooms.hoaMai.id}`)
      .set('Origin', WEB)
      .set('Cookie', an.cookie)
      .send({ capacity: 5 })
      .expect(200);
    expect(await schedule()).toEqual(before);
  });

  it('TC-2-18 AC-US11-06 refuses to retire a room that still has meetings', async () => {
    const path = `rooms/${rooms.hoaMai.id}`;
    const refused = await put(`${path}/status`, { status: 'INACTIVE' }).expect(409);
    const list = await get(`${path}/upcoming-bookings`).expect(200);
    expect(refused.body).toMatchObject({
      code: 'HAS_UPCOMING_BOOKINGS',
      details: list.body as object,
    });
    expect(await affected(`${path}/upcoming-bookings`)).toEqual([m1]);
    expect(await statusOf('rooms', rooms.hoaMai.id)).toBe('ACTIVE');
    expect(await audit()).toEqual([]);
  });

  it('TC-2-19 AC-US11-06 counts a meeting until the moment it ends', async () => {
    await owner.db.query(
      `UPDATE room_bookings SET status = 'CHECKED_IN', checked_in_at = now(), checked_in_by = $1
       WHERE meeting_id = $2`,
      [binh.id, m1],
    );
    const retire = () => put(`rooms/${rooms.hoaMai.id}/status`, { status: 'INACTIVE' });
    now = new Date('2026-12-29T09:30:00+07:00');
    await retire().expect(409);
    now = new Date('2026-12-29T10:00:00+07:00');
    await retire().expect(200);
  });

  it('TC-2-20 AC-US11-06 ignores cancelled meetings', async () => {
    expect(await affected(`rooms/${rooms.hoaSen.id}/upcoming-bookings`)).toEqual([]);
    await put(`rooms/${rooms.hoaSen.id}/status`, { status: 'INACTIVE' }).expect(200);
    await get(`rooms/${rooms.hoaSen.id}`, binh.cookie).expect(404);
  });

  it('TC-2-21 AC-US11-04 has no way to delete a room', async () => {
    const response = await request(running.server)
      .delete(`/api/v1/rooms/${rooms.hoaMai.id}`)
      .set('Origin', WEB)
      .set('Cookie', an.cookie)
      .expect(404);
    expect(response.body).toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      owner.db.query('DELETE FROM rooms WHERE id = $1', [rooms.hoaMai.id]),
    ).rejects.toMatchObject({ constraint: 'room_bookings_room_id_fkey' });
  });

  it('TC-2-22 AC-US11-06 never both books and retires a room', { timeout: 30_000 }, async () => {
    for (let round = 0; round < 20; round++) {
      await owner.db.query('TRUNCATE meetings CASCADE');
      await owner.db.query("UPDATE rooms SET status = 'ACTIVE' WHERE id = $1", [rooms.hoaDao.id]);
      const [booked, retired] = await Promise.all([
        request(running.server)
          .post('/api/v1/meetings')
          .set('Origin', WEB)
          .set('Cookie', binh.cookie)
          .send({
            requestKey: randomUUID(),
            roomId: rooms.hoaDao.id,
            title: 'Họp',
            startAt: '2026-12-29T09:00:00+07:00',
            endAt: '2026-12-29T10:00:00+07:00',
            expectedAttendees: 4,
          }),
        put(`rooms/${rooms.hoaDao.id}/status`, { status: 'INACTIVE' }),
      ]);
      expect([
        [201, 409],
        [409, 200],
      ]).toContainEqual([booked.status, retired.status]);
    }
  });

  it.each(['room', 'device'] as const)(
    'AC-US11-06 AC-US14-04 waits for a booking of the same %s to be saved',
    async (kind) => {
      const path = kind === 'room' ? `rooms/${rooms.hoaDao.id}` : `equipment/${w2}`;
      await owner.db.query('BEGIN');
      await owner.db.query('SELECT 1 FROM rooms WHERE id = $1 FOR NO KEY UPDATE', [
        rooms.hoaDao.id,
      ]);
      await owner.db.query('SELECT 1 FROM equipment WHERE id = $1 FOR NO KEY UPDATE', [w2]);
      const waiting = put(`${path}/status`, { status: 'INACTIVE' }).then((response) => response);
      await new Promise((resolve) => setTimeout(resolve, 200));
      await addMeeting(owner.db, {
        organizerId: binh.id,
        roomId: rooms.hoaDao.id,
        start: '2026-12-30 09:00',
        end: '2026-12-30 10:00',
        expected: 2,
        deviceIds: [w2],
      });
      await owner.db.query('COMMIT');
      expect((await waiting).body).toMatchObject({ code: 'HAS_UPCOMING_BOOKINGS' });
    },
  );

  it('TC-2-23 AC-US20-05 records a change once, with the old and the new status', async () => {
    const path = `rooms/${rooms.hoaMai.id}/status`;
    await put(path, { status: 'MAINTENANCE' }).expect(200);
    await put(path, { status: 'MAINTENANCE' }).expect(200);
    await put(`equipment/${w1}/status`, { status: 'MAINTENANCE' }).expect(200);
    const details = { from: 'ACTIVE', to: 'MAINTENANCE' };
    expect(await audit()).toEqual([
      {
        actor_id: an.id,
        action: 'ROOM_STATUS_CHANGED',
        target_type: 'ROOM',
        target_id: rooms.hoaMai.id,
        details,
      },
      {
        actor_id: an.id,
        action: 'EQUIPMENT_STATUS_CHANGED',
        target_type: 'EQUIPMENT',
        target_id: w1,
        details,
      },
    ]);
  });

  it('TC-2-28 AC-US14-02 lists the meetings that hold a device under maintenance', async () => {
    const before = await schedule();
    expect(await affected(`equipment/${w1}/upcoming-bookings`)).toEqual([m1]);
    expect(await affected(`equipment/${w2}/upcoming-bookings`)).toEqual([]);
    const device = await put(`equipment/${w1}/status`, { status: 'MAINTENANCE' }).expect(200);
    expect(device.body).toMatchObject({ id: w1, status: 'MAINTENANCE' });
    expect(await schedule()).toEqual(before);
  });

  it('TC-2-29 AC-US14-04 refuses to retire or build in a device that is booked', async () => {
    const answers = [
      await put(`equipment/${w1}/room`, { roomId: rooms.hoaLan.id }),
      await put(`equipment/${w1}/status`, { status: 'INACTIVE' }),
    ];
    for (const { status, body } of answers) {
      expect(status).toBe(409);
      expect(body).toMatchObject({
        code: 'HAS_UPCOMING_BOOKINGS',
        details: { total: 1, items: [{ meetingId: m1 }] },
      });
    }
    const { rows } = await owner.db.query(
      'SELECT status, fixed_room_id FROM equipment WHERE id = $1',
      [w1],
    );
    expect(rows).toEqual([{ status: 'ACTIVE', fixed_room_id: null }]);
  });

  it('TC-2-30 AC-US14-04 builds in, frees and retires a device nobody booked', async () => {
    const built = await put(`equipment/${w2}/room`, { roomId: rooms.hoaLan.id }).expect(200);
    expect(built.body).toMatchObject({ room: { id: rooms.hoaLan.id, name: 'Hoa Lan' } });
    const freed = await put(`equipment/${w2}/room`, { roomId: null }).expect(200);
    expect(freed.body).toMatchObject({ room: null });
    await put(`equipment/${w2}/status`, { status: 'INACTIVE' }).expect(200);
  });

  it('AC-US14-02 AC-US14-04 shows the meetings in the room of a built-in device, without blocking', async () => {
    const tv = await addDevice(owner.db, {
      type: 'Màn hình TV',
      code: 'TV-MAI',
      roomId: rooms.hoaMai.id,
    });
    expect(await affected(`equipment/${tv}/upcoming-bookings`)).toEqual([m1]);
    await put(`equipment/${tv}/status`, { status: 'INACTIVE' }).expect(200);
  });

  it('AC-US14-04 builds a device only into a room in use', async () => {
    const closed = await put(`equipment/${w2}/room`, { roomId: rooms.phongCu.id }).expect(409);
    expect(closed.body).toMatchObject({ code: 'INVALID_STATE' });
    const unknown = await put(`equipment/${w2}/room`, { roomId: randomUUID() }).expect(400);
    expect(unknown.body).toMatchObject({
      details: { fields: [{ path: 'roomId', reason: 'unknown' }] },
    });
  });

  it('gives at most 50 meetings, the nearest first, and says how many there are', async () => {
    for (let i = 0; i < 51; i++) {
      const day = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
      await addMeeting(owner.db, {
        title: `Họp ${i}`,
        organizerId: binh.id,
        roomId: rooms.hoaCuc.id,
        start: `${day} 09:00`,
        end: `${day} 10:00`,
        expected: 2,
      });
    }
    const response = await get(`rooms/${rooms.hoaCuc.id}/upcoming-bookings`).expect(200);
    const { total, items } = response.body as { total: number; items: { title: string }[] };
    expect(total).toBe(51);
    expect(items.map(({ title }) => title)).toEqual(
      Array.from({ length: 50 }, (_, i) => `Họp ${i}`),
    );
  });

  it('AC-US11-05 AC-US14-03 is for administrators only, and refuses what it does not know', async () => {
    const room = `rooms/${rooms.hoaDao.id}`;
    const device = `equipment/${w2}`;
    for (const [cookie, status] of [
      [binh.cookie, 403],
      ['', 401],
    ] as const) {
      for (const path of [room, device]) {
        await get(`${path}/upcoming-bookings`, cookie).expect(status);
        await put(`${path}/status`, { status: 'MAINTENANCE' }, cookie).expect(status);
      }
      await put(`${device}/room`, { roomId: null }, cookie).expect(status);
    }
    for (const path of [room, device]) {
      await put(`${path}/status`, { status: 'BROKEN' }).expect(400);
      await put(`${path}/status`, {}).expect(400);
    }
    await put(`${device}/room`, {}).expect(400);
    for (const path of [`rooms/${randomUUID()}`, `equipment/${randomUUID()}`]) {
      await get(`${path}/upcoming-bookings`).expect(404);
      await put(`${path}/status`, { status: 'ACTIVE' }).expect(404);
    }
    await put(`equipment/${randomUUID()}/room`, { roomId: null }).expect(404);
    expect(await audit()).toEqual([]);
  });
});
