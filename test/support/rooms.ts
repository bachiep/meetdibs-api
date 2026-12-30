import type { Client } from 'pg';

type Status = 'ACTIVE' | 'MAINTENANCE' | 'INACTIVE';

interface Room {
  name: string;
  capacity: number;
  status?: Status;
  location?: string;
  description?: string;
}

export async function addRoom(db: Client, room: Room) {
  const { name, capacity, status = 'ACTIVE', location = null, description = null } = room;
  const { rows } = await db.query<{ id: string; check_in_code: string }>(
    `INSERT INTO rooms (name, capacity, status, location, description)
     VALUES ($1, $2, $3, $4, $5) RETURNING id, check_in_code`,
    [name, capacity, status, location, description],
  );
  return { id: rows[0]!.id, checkInCode: rows[0]!.check_in_code };
}

interface Device {
  type: string;
  code: string;
  roomId?: string;
  status?: Status;
}

const TYPE_CODES: Record<string, string> = {
  'Máy chiếu': 'MC',
  'Màn hình TV': 'TV',
  Webcam: 'WC',
  Micro: 'MI',
};

/** Adds one device, and its type when this is the first of the kind. */
export async function addDevice(db: Client, { type, code, roomId, status = 'ACTIVE' }: Device) {
  await db.query(
    'INSERT INTO equipment_types (name, code) VALUES ($1, $2) ON CONFLICT DO NOTHING',
    [type, TYPE_CODES[type]],
  );
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO equipment (equipment_type_id, asset_code, name, fixed_room_id, status)
     SELECT id, $2, $2, $3, $4 FROM equipment_types
     WHERE name = $1 AND company_id = current_setting('app.company_id')::uuid RETURNING id`,
    [type, code, roomId ?? null, status],
  );
  return rows[0]!.id;
}

/** The seven rooms shared by the test cases, with their built-in devices. */
export async function addSharedRooms(db: Client) {
  const hoaDao = await addRoom(db, { name: 'Hoa Đào', capacity: 4 });
  const hoaLan = await addRoom(db, {
    name: 'Hoa Lan',
    capacity: 6,
    location: 'Tầng 2',
    description: 'Cạnh thang máy',
  });
  const hoaSen = await addRoom(db, { name: 'Hoa Sen', capacity: 6 });
  const hoaMai = await addRoom(db, { name: 'Hoa Mai', capacity: 8 });
  const hoaCuc = await addRoom(db, { name: 'Hoa Cúc', capacity: 10 });
  const phuongVy = await addRoom(db, { name: 'Phượng Vỹ', capacity: 8, status: 'MAINTENANCE' });
  const phongCu = await addRoom(db, { name: 'Phòng Cũ', capacity: 8, status: 'INACTIVE' });
  const projector = await addDevice(db, { type: 'Máy chiếu', code: 'MC-LAN', roomId: hoaLan.id });
  await addDevice(db, { type: 'Màn hình TV', code: 'TV-SEN', roomId: hoaSen.id });
  await addDevice(db, { type: 'Máy chiếu', code: 'MC-CUC', roomId: hoaCuc.id });
  return { hoaDao, hoaLan, hoaSen, hoaMai, hoaCuc, phuongVy, phongCu, projector };
}
