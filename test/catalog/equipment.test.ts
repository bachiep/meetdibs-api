import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { api, startApp, WEB } from '../support/app.js';
import { connectOwner, PASSWORD, type Role } from '../support/people.js';
import { addDevice, addSharedRooms } from '../support/rooms.js';

interface Device {
  id: string;
  type: { id: string; name: string };
  assetCode: string;
  name: string;
  room: { id: string; name: string } | null;
  status: string;
  details: { brand: string | null; model: string | null; serialNumber: string | null } | null;
}
interface Kind {
  id: string;
  name: string;
  guide: string | null;
  nextAssetCode: string | null;
}
const NO_DETAILS = { brand: null, model: null, serialNumber: null };

const wrong = (path: string, reason: string) => ({
  code: 'VALIDATION_FAILED',
  details: { fields: [{ path, reason }] },
});

describe('US-14 equipment', () => {
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let rooms: Awaited<ReturnType<typeof addSharedRooms>>;
  let types: Record<string, string>;
  let admin: string;
  let organizer: string;

  const signInAs = async (role: Role) => {
    const { email } = await owner.addUser({ roles: [role] });
    const response = await api(running.server)
      .post('/api/v1/auth/login')
      .set('Origin', WEB)
      .send({ email, password: PASSWORD })
      .expect(200);
    return response.get('Set-Cookie')![0]!.split(';')[0]!;
  };
  const get = (path: string, cookie = admin) =>
    api(running.server).get(`/api/v1/${path}`).set('Cookie', cookie);
  const add = (body: object, cookie = admin) =>
    api(running.server)
      .post('/api/v1/equipment')
      .set('Origin', WEB)
      .set('Cookie', cookie)
      .send(body);
  const change = (id: string, body: object, cookie = admin) =>
    api(running.server)
      .patch(`/api/v1/equipment/${id}`)
      .set('Origin', WEB)
      .set('Cookie', cookie)
      .send(body);
  const kinds = async (cookie = admin) => {
    const response = await get('equipment-types', cookie).expect(200);
    const { items } = response.body as { items: Kind[] };
    return Object.fromEntries(items.map((kind) => [kind.name, kind]));
  };
  const writeGuide = (id: string, guide: unknown, cookie = admin) =>
    api(running.server)
      .patch(`/api/v1/equipment-types/${id}`)
      .set('Origin', WEB)
      .set('Cookie', cookie)
      .send({ guide });
  const listed = async (cookie = admin) => {
    const response = await get('equipment?pageSize=100', cookie).expect(200);
    return response.body as { items: Device[]; total: number };
  };
  const saved = async () =>
    (await owner.db.query<object>('SELECT * FROM equipment ORDER BY id')).rows;
  const webcam = (changes: object = {}) => ({
    typeId: types.Webcam,
    assetCode: 'WC-09',
    name: 'Webcam 9',
    ...changes,
  });

  beforeAll(async () => {
    running = await startApp();
    owner = await connectOwner(running.database.url('meetdibs_owner'));
    admin = await signInAs('ADMIN');
    organizer = await signInAs('ORGANIZER');
    const response = await get('equipment-types').expect(200);
    const { items } = response.body as { items: { id: string; name: string }[] };
    types = Object.fromEntries(items.map(({ id, name }) => [name, id]));
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    await owner.db.query('TRUNCATE rooms, equipment CASCADE');
    rooms = await addSharedRooms(owner.db);
  });

  it('gives everyone the kinds of equipment, by name', async () => {
    const response = await get('equipment-types', organizer).expect(200);
    const { items } = response.body as { items: { name: string }[] };
    expect(items.map(({ name }) => name).sort()).toEqual(
      ['Bảng trắng', 'Loa hội nghị', 'Màn hình TV', 'Máy chiếu', 'Webcam'].sort(),
    );
  });

  it('TC-2-25 adds a device that moves around and one that belongs to a room', async () => {
    const mobile = await add(webcam({ assetCode: ' WC-09 ', name: ' Webcam 9 ' })).expect(201);
    const { id, ...rest } = mobile.body as Device;
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(rest).toEqual({
      type: { id: types.Webcam, name: 'Webcam' },
      assetCode: 'WC-09',
      name: 'Webcam 9',
      room: null,
      status: 'ACTIVE',
      details: NO_DETAILS,
    });

    const projector = { typeId: types['Máy chiếu'], assetCode: 'MC-DAO', name: 'Máy chiếu' };
    const fixed = await add({ ...projector, roomId: rooms.hoaDao.id }).expect(201);
    expect((fixed.body as Device).room).toEqual({ id: rooms.hoaDao.id, name: 'Hoa Đào' });
    const room = await get(`rooms/${rooms.hoaDao.id}`).expect(200);
    expect((room.body as { equipment: unknown }).equipment).toEqual([
      { type: 'Máy chiếu', count: 1 },
    ]);
  });

  it('TC-2-26 names the one field that is wrong', async () => {
    const before = await saved();
    for (const assetCode of ['MC-LAN', ' mc-lan ']) {
      const answer = await add(webcam({ assetCode })).expect(400);
      expect(answer.body).toMatchObject(wrong('assetCode', 'taken'));
    }
    const unknownType = await add(webcam({ typeId: randomUUID() })).expect(400);
    expect(unknownType.body).toMatchObject(wrong('typeId', 'unknown'));
    const unknownRoom = await add(webcam({ roomId: randomUUID() })).expect(400);
    expect(unknownRoom.body).toMatchObject(wrong('roomId', 'unknown'));
    for (const [path, value] of [
      ['assetCode', '   '],
      ['assetCode', 'a'.repeat(51)],
      ['name', ''],
      ['name', 'a'.repeat(101)],
    ] as const) {
      const answer = await add(webcam({ [path]: value })).expect(400);
      const { details } = answer.body as { details: { fields: { path: string }[] } };
      expect(details.fields.map((field) => field.path)).toEqual([path]);
    }
    expect(await saved()).toEqual(before);
  });

  it('lets one of two administrators have the same asset code', async () => {
    for (let round = 0; round < 10; round++) {
      const body = webcam({ assetCode: `WC-${round}` });
      const answers = await Promise.all([add(body), add(body)]);
      expect(answers.map(({ status }) => status).sort()).toEqual([201, 400]);
    }
  });

  it('TC-2-27 refuses to put a device in a retired room', async () => {
    const before = await saved();
    const answer = await add(webcam({ roomId: rooms.phongCu.id })).expect(409);
    expect(answer.body).toMatchObject({ code: 'INVALID_STATE' });
    expect(await saved()).toEqual(before);
    await add(webcam({ roomId: rooms.phuongVy.id })).expect(201); // under maintenance is fine
  });

  it('never puts a device in a room that is being retired', async () => {
    await owner.db.query('BEGIN');
    await owner.db.query("UPDATE rooms SET status = 'INACTIVE' WHERE id = $1", [rooms.hoaSen.id]);
    const waiting = add(webcam({ roomId: rooms.hoaSen.id })).then((response) => response);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await owner.db.query('COMMIT');
    expect((await waiting).body).toMatchObject({ code: 'INVALID_STATE' });
  });

  it('changes only the fields that were sent, and keeps its own asset code', async () => {
    const { id } = (await add(webcam({ roomId: rooms.hoaMai.id })).expect(201)).body as Device;
    const renamed = await change(id, { name: 'Webcam phòng Mai', assetCode: 'wc-09' }).expect(200);
    expect(renamed.body).toEqual({
      id,
      type: { id: types.Webcam, name: 'Webcam' },
      assetCode: 'wc-09',
      name: 'Webcam phòng Mai',
      room: { id: rooms.hoaMai.id, name: 'Hoa Mai' },
      status: 'ACTIVE',
      details: NO_DETAILS,
    });
    const taken = await change(id, { assetCode: 'MC-LAN' }).expect(400);
    expect(taken.body).toMatchObject(wrong('assetCode', 'taken'));
  });

  it('refuses fields that need a look at the schedule first', async () => {
    const before = await saved();
    for (const body of [{}, { status: 'INACTIVE' }, { roomId: null }, { typeId: types.Webcam }]) {
      await change(rooms.projector, body).expect(400);
    }
    await add(webcam({ status: 'MAINTENANCE' })).expect(400);
    await change(randomUUID(), { name: 'Webcam' }).expect(404);
    await change('khong-phai-ma', { name: 'Webcam' }).expect(400);
    expect(await saved()).toEqual(before);
  });

  it('lists devices by kind then asset code, page by page', async () => {
    await add(webcam()).expect(201);
    const { items, total } = await listed();
    expect(total).toBe(4);
    expect(items.map(({ assetCode }) => assetCode).sort()).toEqual([
      'MC-CUC',
      'MC-LAN',
      'TV-SEN',
      'WC-09',
    ]);
    const projectors = items.filter(({ type }) => type.name === 'Máy chiếu');
    expect(projectors.map(({ assetCode }) => assetCode)).toEqual(['MC-CUC', 'MC-LAN']);
    const second = await get('equipment?page=2&pageSize=3').expect(200);
    expect(second.body).toMatchObject({ items: items.slice(3), total: 4 });
  });

  describe('search', () => {
    interface Found {
      items: Device[];
      total: number;
      byType: { typeId: string; count: number }[];
    }
    const search = async (query: Record<string, string | number>, cookie = admin) => {
      const response = await get('equipment', cookie).query(query).expect(200);
      const { items, total, byType } = response.body as Found;
      return { codes: items.map(({ assetCode }) => assetCode), total, byType };
    };
    const counts = (webcams: number, projectors: number, screens: number) =>
      expect.arrayContaining([
        { typeId: types.Webcam, count: webcams },
        { typeId: types['Máy chiếu'], count: projectors },
        { typeId: types['Màn hình TV'], count: screens },
        { typeId: types['Bảng trắng'], count: 0 },
        { typeId: types['Loa hội nghị'], count: 0 },
      ]) as unknown;

    beforeEach(async () => {
      await add(webcam({ assetCode: 'W1', name: 'Webcam Ống Kính Rộng' })).expect(201);
      await add(webcam({ assetCode: 'W2', name: 'Webcam nhỏ' })).expect(201);
    });

    it('AC-US14-06 counts maintenance across pages, keywords and kinds', async () => {
      await owner.db.query(
        `INSERT INTO equipment (equipment_type_id, asset_code, name, status)
         SELECT $1, 'BT-' || n, 'Camera', 'MAINTENANCE' FROM generate_series(100, 200) AS n`,
        [types.Webcam],
      );
      await addDevice(owner.db, { type: 'Máy chiếu', code: 'BT-MC', status: 'MAINTENANCE' });
      await addDevice(owner.db, { type: 'Webcam', code: 'BT-ACTIVE' });
      const filter = { status: 'MAINTENANCE', q: 'bt-', typeId: types.Webcam! };
      expect(await search({ ...filter, page: 2, pageSize: 100 })).toEqual({
        codes: ['BT-200'],
        total: 101,
        byType: counts(101, 1, 0),
      });
      expect((await search({ status: 'MAINTENANCE', pageSize: 1 })).total).toBe(102);
      expect((await search({ q: 'bt-' })).total).toBe(103);
      expect((await search({ ...filter, q: 'camera' })).byType).toEqual(counts(101, 0, 0));
    });

    it('AC-US14-06 rejects unknown status and keeps retired devices private', async () => {
      await addDevice(owner.db, { type: 'Webcam', code: 'OLD', status: 'INACTIVE' });
      await addDevice(owner.db, { type: 'Webcam', code: 'HIDDEN', roomId: rooms.phongCu.id });
      expect((await search({ status: 'INACTIVE' })).codes).toEqual(['OLD']);
      expect(await search({ status: 'INACTIVE' }, organizer)).toEqual({
        codes: [],
        total: 0,
        byType: counts(0, 0, 0),
      });
      expect(await search({ status: 'ACTIVE' }, organizer)).toMatchObject({
        total: 5,
        byType: counts(2, 2, 1),
      });
      await get('equipment').query({ status: 'BROKEN' }).expect(400);
    });

    it('TC-2-94 finds a part of the code or the name, letter for letter', async () => {
      for (const q of ['w1', 'W1', ' w1 ', 'ống kính']) {
        expect(await search({ q })).toMatchObject({ codes: ['W1'], total: 1 });
      }
      for (const q of ['%', '_', '\\']) {
        expect(await search({ q })).toMatchObject({ codes: [], total: 0 });
      }
      expect((await search({ q: '' })).total).toBe(5);
      expect(await search({ typeId: randomUUID() })).toMatchObject({ codes: [], total: 0 });
      const tooLong = await get('equipment')
        .query({ q: 'a'.repeat(101) })
        .expect(400);
      expect(tooLong.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      await get('equipment').query({ typeId: 'webcam' }).expect(400);
    });

    it('TC-2-95 counts every kind, whichever one is chosen', async () => {
      const second = await search({ typeId: types.Webcam!, page: 2, pageSize: 1 });
      expect(second).toEqual({ codes: ['W2'], total: 2, byType: counts(2, 2, 1) });
      expect(second.byType).toHaveLength(5);
      expect(await search({ q: 'w2' })).toEqual({
        codes: ['W2'],
        total: 1,
        byType: counts(1, 0, 0),
      });
    });

    it('does not count what the viewer may not see', async () => {
      await addDevice(owner.db, { type: 'Webcam', code: 'WC-CU', status: 'INACTIVE' });
      await addDevice(owner.db, { type: 'Webcam', code: 'WC-PC', roomId: rooms.phongCu.id });
      expect((await search({})).byType).toEqual(counts(4, 2, 1));
      expect((await search({}, organizer)).byType).toEqual(counts(2, 2, 1));
      expect((await search({ q: 'wc-' }, organizer)).total).toBe(0);
    });
  });

  it('shows retired devices, and devices in retired rooms, to administrators only', async () => {
    await addDevice(owner.db, { type: 'Webcam', code: 'WC-CU', status: 'INACTIVE' });
    await addDevice(owner.db, { type: 'Webcam', code: 'WC-PC', roomId: rooms.phongCu.id });
    await addDevice(owner.db, { type: 'Webcam', code: 'WC-BT', status: 'MAINTENANCE' });
    const codes = ({ items }: { items: Device[] }) => items.map(({ assetCode }) => assetCode);
    const all = await listed();
    expect(codes(all)).toEqual(expect.arrayContaining(['WC-CU', 'WC-PC', 'WC-BT']));
    expect(all.total).toBe(6);
    const some = await listed(organizer);
    expect(codes(some)).toContain('WC-BT');
    expect(codes(some)).not.toContain('WC-CU');
    expect(codes(some)).not.toContain('WC-PC');
    expect(some.total).toBe(4);
  });

  describe('asset codes', () => {
    const suggestions = async (cookie = admin) => {
      const all = await kinds(cookie);
      return ['Máy chiếu', 'Màn hình TV', 'Webcam'].map((name) => all[name]!.nextAssetCode);
    };

    it('AC-US14-07 TC-2-110 suggests the number after the highest one, to administrators', async () => {
      await addDevice(owner.db, { type: 'Máy chiếu', code: 'mc-008', status: 'INACTIVE' });
      await addDevice(owner.db, { type: 'Máy chiếu', code: 'MC-12A' });
      await addDevice(owner.db, { type: 'Màn hình TV', code: 'TV-999' });
      expect(await suggestions()).toEqual(['MC-009', 'TV-1000', 'WC-001']);
      expect(await suggestions(organizer)).toEqual([null, null, null]);
    });

    it('AC-US14-07 TC-2-111 gives one code to one of two administrators', async () => {
      await addDevice(owner.db, { type: 'Máy chiếu', code: 'MC-008' });
      const body = { typeId: types['Máy chiếu'], assetCode: 'MC-009', name: 'Máy chiếu' };
      const answers = await Promise.all([add(body), add(body)]);
      expect(answers.map(({ status }) => status).sort()).toEqual([201, 400]);
      const refused = answers.find(({ status }) => status === 400)!;
      expect(refused.body).toMatchObject(wrong('assetCode', 'taken'));
      expect((await suggestions())[0]).toBe('MC-010');
    });
  });

  describe('what the maker printed on it', () => {
    const star = { brand: 'Sao', model: 'S1', serialNumber: 'AB12' };

    it('AC-US14-08 TC-2-112 refuses a serial number twice from one maker', async () => {
      const first = await add(webcam({ assetCode: 'W1', ...star })).expect(201);
      expect((first.body as Device).details).toEqual(star);
      const again = webcam({ assetCode: 'W2', brand: 'sao', serialNumber: ' ab12 ' });
      expect((await add(again).expect(400)).body).toMatchObject(wrong('serialNumber', 'taken'));
      await add(webcam({ assetCode: 'W3', brand: 'Trăng', serialNumber: 'AB12' })).expect(201);

      await add(webcam({ assetCode: 'W4', serialNumber: 'X1' })).expect(201);
      const noBrand = await add(webcam({ assetCode: 'W5', serialNumber: 'X1' })).expect(400);
      expect(noBrand.body).toMatchObject(wrong('serialNumber', 'taken'));
      for (const assetCode of ['W6', 'W7']) await add(webcam({ assetCode })).expect(201);

      const { id } = first.body as Device;
      const cleared = await change(id, { serialNumber: null }).expect(200);
      expect((cleared.body as Device).details).toEqual({ ...star, serialNumber: null });
      await add(again).expect(201);
      expect((await change(id, { serialNumber: 'AB12' }).expect(400)).body).toMatchObject(
        wrong('serialNumber', 'taken'),
      );
    });

    it('AC-US14-08 names the field that is too long or blank', async () => {
      for (const field of ['brand', 'model', 'serialNumber']) {
        for (const value of ['  ', 'a'.repeat(101)]) {
          const answer = await add(webcam({ [field]: value })).expect(400);
          const { details } = answer.body as { details: { fields: { path: string }[] } };
          expect(details.fields.map(({ path }) => path)).toEqual([field]);
        }
      }
    });

    it('AC-US14-08 AC-US14-06 TC-2-113 shows and finds it for administrators only', async () => {
      await add(webcam({ assetCode: 'W1', ...star })).expect(201);
      const search = async (cookie: string) =>
        (await get('equipment', cookie).query({ q: 'ab12' }).expect(200)).body as {
          items: Device[];
          total: number;
          byType: { count: number }[];
        };
      expect(await search(admin)).toMatchObject({ items: [{ details: star }], total: 1 });
      const hidden = await search(organizer);
      expect(hidden).toMatchObject({ items: [], total: 0 });
      expect(hidden.byType.every(({ count }) => count === 0)).toBe(true);
      const all = await listed(organizer);
      expect(all.items.find(({ assetCode }) => assetCode === 'W1')?.details).toBeNull();
      expect(JSON.stringify(all)).not.toMatch(/Sao|S1|AB12/);
    });
  });

  it('AC-US14-09 AC-US10-04 TC-2-114 lets administrators write how to use a kind', async () => {
    const id = types.Webcam!;
    const guide = 'Cắm dây USB.\nChọn webcam trong <b>ứng dụng họp</b>.';
    const answer = await writeGuide(id, ` ${guide} `).expect(200);
    expect(answer.body).toMatchObject({ id, name: 'Webcam', guide });
    expect((await kinds(organizer)).Webcam).toMatchObject({ guide });
    expect((await kinds())['Máy chiếu']).toMatchObject({ guide: null });

    await writeGuide(id, 'a'.repeat(2000)).expect(200);
    for (const wrongGuide of ['a'.repeat(2001), '   ', undefined]) {
      await writeGuide(id, wrongGuide).expect(400);
    }
    await writeGuide(randomUUID(), guide).expect(404);
    expect((await writeGuide(id, guide, organizer)).body).toMatchObject({ code: 'FORBIDDEN' });
    expect((await kinds()).Webcam!.guide).toHaveLength(2000);
    await writeGuide(id, null).expect(200);
    expect((await kinds(organizer)).Webcam!.guide).toBeNull();
  });

  it('TC-2-31 lets only administrators add and change', async () => {
    const before = await saved();
    const participant = await signInAs('PARTICIPANT');
    for (const [cookie, code] of [
      [organizer, 'FORBIDDEN'],
      [participant, 'FORBIDDEN'],
      ['', 'UNAUTHENTICATED'],
    ] as const) {
      expect((await add(webcam(), cookie)).body).toMatchObject({ code });
      expect((await change(rooms.projector, { name: 'X' }, cookie)).body).toMatchObject({ code });
    }
    for (const path of ['equipment', 'equipment-types']) await get(path, '').expect(401);
    expect(await saved()).toEqual(before);
  });
});
