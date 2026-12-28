import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { startApp, WEB } from '../support/app.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';
import { addDevice, addSharedRooms } from '../support/rooms.js';

interface RoomBody {
  name: string;
  status: string;
}

describe('US-10 rooms', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let rooms: Awaited<ReturnType<typeof addSharedRooms>>;
  let admin: string;
  let participant: string;

  const signInAs = async (role: Role) => {
    const { email } = await owner.addUser({ roles: [role] });
    const response = await request(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email, password: PASSWORD })
      .expect(200);
    return response.get('Set-Cookie')![0]!.split(';')[0]!;
  };
  const get = (path: string, cookie = '') =>
    request(running.server).get(`/api/v1/${path}`).set('Cookie', cookie);
  const list = async (path: string, cookie: string) =>
    (await get(path, cookie).expect(200)).body as { items: RoomBody[]; total: number };

  beforeAll(async () => {
    running = await startApp();
    owner = await connectOwner(running.database.url('meetdibs_owner'));
    admin = await signInAs('ADMIN');
    participant = await signInAs('PARTICIPANT');
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    await owner.db.query('TRUNCATE rooms, equipment, equipment_types CASCADE');
    rooms = await addSharedRooms(owner.db);
  });

  it('AC-US10-01, AC-US10-02 lists the rooms in use, by name, without the retired one', async () => {
    const { items, total } = await list('rooms', participant);
    expect(items.map(({ name }) => name)).toEqual([
      'Hoa Cúc',
      'Hoa Đào',
      'Hoa Lan',
      'Hoa Mai',
      'Hoa Sen',
      'Phượng Vỹ',
    ]);
    expect(total).toBe(6);
    expect(items.at(-1)!.status).toBe('MAINTENANCE');
  });

  it('shows the retired room to an administrator', async () => {
    const { items, total } = await list('rooms', admin);
    expect(items.map(({ name }) => name)).toContain('Phòng Cũ');
    expect(total).toBe(7);
  });

  it('gives the rooms page by page', async () => {
    const { items, total } = await list('rooms?pageSize=2&page=2', participant);
    expect(items.map(({ name }) => name)).toEqual(['Hoa Lan', 'Hoa Mai']);
    expect(total).toBe(6);
    await get('rooms?page=0', participant).expect(400);
  });

  it('AC-US10-01 shows a room with the built-in devices that work', async () => {
    const path = `rooms/${rooms.hoaLan.id}`;
    expect((await get(path, participant).expect(200)).body).toEqual({
      id: rooms.hoaLan.id,
      name: 'Hoa Lan',
      location: 'Tầng 2',
      capacity: 6,
      description: 'Cạnh thang máy',
      status: 'ACTIVE',
      equipment: [{ type: 'Máy chiếu', count: 1 }],
    });
    await owner.db.query(`UPDATE equipment SET status = 'MAINTENANCE' WHERE id = $1`, [
      rooms.projector,
    ]);
    expect((await get(path, participant)).body).toMatchObject({ equipment: [] });
  });

  it('counts devices of the same type together and leaves movable ones out', async () => {
    await addDevice(owner.db, { type: 'Micro', code: 'MIC-1', roomId: rooms.hoaLan.id });
    await addDevice(owner.db, { type: 'Micro', code: 'MIC-2', roomId: rooms.hoaLan.id });
    await addDevice(owner.db, { type: 'Micro', code: 'MIC-3' });
    expect((await get(`rooms/${rooms.hoaLan.id}`, participant)).body).toMatchObject({
      equipment: [
        { type: 'Máy chiếu', count: 1 },
        { type: 'Micro', count: 2 },
      ],
    });
  });

  it('AC-US10-02 hides a retired room from everyone but administrators', async () => {
    const path = `rooms/${rooms.phongCu.id}`;
    expect((await get(path, participant).expect(404)).body).toMatchObject({ code: 'NOT_FOUND' });
    expect((await get(path, admin).expect(200)).body).toMatchObject({
      name: 'Phòng Cũ',
      status: 'INACTIVE',
    });
  });

  it('answers 404 for a room that does not exist and 400 for a broken id', async () => {
    await get(`rooms/${randomUUID()}`, participant).expect(404);
    await get('rooms/not-an-id', participant).expect(400);
  });

  it('AC-US10-03 asks for a sign-in first', async () => {
    for (const path of ['rooms', `rooms/${rooms.hoaLan.id}`]) {
      expect((await get(path).expect(401)).body).toMatchObject({ code: 'UNAUTHENTICATED' });
    }
  });

  it('AC-US27-07 never gives away the check-in code, not even to administrators', async () => {
    for (const cookie of [participant, admin]) {
      for (const path of ['rooms', `rooms/${rooms.hoaLan.id}`]) {
        const { text } = await get(path, cookie).expect(200);
        expect(text).not.toMatch(/check_?in_?code/i);
        expect(text).not.toContain(rooms.hoaLan.checkInCode);
      }
    }
  });
});
