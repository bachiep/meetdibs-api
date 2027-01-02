import { sql } from 'kysely';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { PageQuery } from '../platform/http/page.js';
import { ResourceStatus } from './rooms.js';

const Named = z.strictObject({ id: z.uuid(), name: z.string() });

export const EquipmentType = Named.extend({
  /** How to use this kind of device, as plain text. */
  guide: z.string().nullable(),
  /** A free asset code for the next one, for administrators only. */
  nextAssetCode: z.string().nullable(),
});
export type EquipmentType = z.infer<typeof EquipmentType>;
export const EquipmentTypeList = z.strictObject({ items: z.array(EquipmentType) });

export const EquipmentTypeChanges = z.strictObject({
  guide: z.string().trim().min(1).max(2000).nullable(),
});
export type EquipmentTypeChanges = z.infer<typeof EquipmentTypeChanges>;

export const Device = z.strictObject({
  id: z.uuid(),
  type: Named,
  assetCode: z.string(),
  name: z.string(),
  /** The room it is built into; `null` for a device that moves around. */
  room: Named.nullable(),
  status: ResourceStatus,
  /** What the maker printed on it, for administrators only. */
  details: z
    .strictObject({
      brand: z.string().nullable(),
      model: z.string().nullable(),
      serialNumber: z.string().nullable(),
    })
    .nullable(),
});
export type Device = z.infer<typeof Device>;
export const DeviceList = z.strictObject({
  items: z.array(Device),
  total: z.int(),
  /** Every kind, also with none: how many devices match `q` and `status`, whichever kind is chosen. */
  byType: z.array(z.strictObject({ typeId: z.uuid(), count: z.int() })),
});

export const DeviceQuery = PageQuery.extend({
  /** A part of the name or the asset code; for administrators also of the serial number. */
  q: z.string().trim().max(100).default(''),
  typeId: z.uuid().optional(),
  status: ResourceStatus.optional(),
});
export type DeviceQuery = z.infer<typeof DeviceQuery>;

const assetCode = z.string().trim().min(1).max(50);
const name = z.string().trim().min(1).max(100);
const details = {
  brand: name.nullable().optional(),
  model: name.nullable().optional(),
  serialNumber: name.nullable().optional(),
};

export const NewDevice = z.strictObject({
  typeId: z.uuid(),
  assetCode,
  name,
  roomId: z.uuid().nullable().optional(),
  ...details,
});
export type NewDevice = z.infer<typeof NewDevice>;
// Kind, room and status are left out: meetings may already count on them.
export const DeviceChanges = z
  .strictObject({ assetCode: assetCode.optional(), name: name.optional(), ...details })
  .refine((changes) => Object.values(changes).some((value) => value !== undefined));
export type DeviceChanges = z.infer<typeof DeviceChanges>;

/** Retired devices, devices in retired rooms and serial numbers are for administrators only. */
interface Viewer {
  isAdmin: boolean;
}

const selectTypes = (db: Queryable) =>
  db.selectFrom('equipment_types as t').select((eb) => [
    't.id',
    't.name',
    't.code',
    't.guide',
    // Retired devices count too: their labels may still be on something.
    eb
      .selectFrom('equipment as e')
      .select(sql<number | null>`max(substring(e.asset_code FROM '[0-9]+$')::integer)`.as('n'))
      .where(sql<boolean>`e.asset_code ~* ('^' || t.code || '-[0-9]{1,9}$')`)
      .as('highest'),
  ]);

type TypeRow = Awaited<ReturnType<ReturnType<typeof selectTypes>['executeTakeFirstOrThrow']>>;
const toType = ({ id, name, code, guide, highest }: TypeRow, { isAdmin }: Viewer) => ({
  id,
  name,
  guide,
  nextAssetCode: isAdmin ? `${code}-${String((highest ?? 0) + 1).padStart(3, '0')}` : null,
});

export async function listEquipmentTypes(
  db: Queryable,
  viewer: Viewer,
): Promise<z.infer<typeof EquipmentTypeList>> {
  const rows = await selectTypes(db).orderBy('t.name').execute();
  return { items: rows.map((row) => toType(row, viewer)) };
}

export async function changeEquipmentType(
  db: Queryable,
  id: string,
  { guide }: EquipmentTypeChanges,
): Promise<EquipmentType> {
  await db.updateTable('equipment_types').set({ guide }).where('id', '=', id).execute();
  const row = await selectTypes(db).where('t.id', '=', id).executeTakeFirst();
  if (!row) throw new AppError('NOT_FOUND', 'Không tìm thấy loại thiết bị.');
  return toType(row, { isAdmin: true });
}

type DeviceFilters = Pick<DeviceQuery, 'q' | 'status'>;
const visibleDevices = (db: Queryable, { isAdmin }: Viewer, { q, status }: DeviceFilters) =>
  db
    .selectFrom('equipment as e')
    .innerJoin('equipment_types as t', 't.id', 'e.equipment_type_id')
    .leftJoin('rooms as r', 'r.id', 'e.fixed_room_id')
    .$if(!isAdmin, (query) =>
      query
        .where('e.status', '<>', 'INACTIVE')
        .where((eb) => eb.or([eb('r.id', 'is', null), eb('r.status', '<>', 'INACTIVE')])),
    )
    .$if(status !== undefined, (query) => query.where('e.status', '=', status!))
    // Not LIKE: % and _ are looked for as they are.
    .$if(q !== '', (query) =>
      query.where(
        sql<boolean>`(strpos(lower(e.name), lower(${q})) > 0
          OR strpos(lower(e.asset_code), lower(${q})) > 0
          OR (${isAdmin} AND strpos(lower(e.serial_number), lower(${q})) > 0))`,
      ),
    );

const selectDevices = (db: Queryable, viewer: Viewer, filters: DeviceFilters = { q: '' }) =>
  visibleDevices(db, viewer, filters).select((eb) => [
    'e.id',
    't.id as type_id',
    't.name as type_name',
    'e.asset_code',
    'e.name',
    'r.id as room_id',
    'r.name as room_name',
    'e.brand',
    'e.model',
    'e.serial_number',
    eb.ref('e.status').$castTo<Device['status']>().as('status'),
  ]);

type Row = Awaited<ReturnType<ReturnType<typeof selectDevices>['executeTakeFirstOrThrow']>>;
const toDevice = (row: Row, { isAdmin }: Viewer): Device => ({
  id: row.id,
  type: { id: row.type_id, name: row.type_name },
  assetCode: row.asset_code,
  name: row.name,
  room:
    row.room_id !== null && row.room_name !== null
      ? { id: row.room_id, name: row.room_name }
      : null,
  status: row.status,
  details: isAdmin ? { brand: row.brand, model: row.model, serialNumber: row.serial_number } : null,
});

export async function listDevices(
  db: Queryable,
  viewer: Viewer,
  { page, pageSize, typeId, ...filters }: DeviceQuery,
): Promise<z.infer<typeof DeviceList>> {
  const [rows, byType] = await Promise.all([
    selectDevices(db, viewer, filters)
      .$if(typeId !== undefined, (query) => query.where('t.id', '=', typeId!))
      .orderBy('t.name')
      .orderBy('e.asset_code')
      .orderBy('e.id')
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    db
      .selectFrom('equipment_types as k')
      .leftJoin(
        visibleDevices(db, viewer, filters).select(['e.id', 'e.equipment_type_id']).as('d'),
        'd.equipment_type_id',
        'k.id',
      )
      .select((eb) => [
        'k.id as typeId',
        eb.cast<number>(eb.fn.count('d.id'), 'integer').as('count'),
      ])
      .groupBy('k.id')
      .orderBy('k.name')
      .execute(),
  ]);
  const total = byType
    .filter((kind) => typeId === undefined || kind.typeId === typeId)
    .reduce((sum, { count }) => sum + count, 0);
  return { items: rows.map((row) => toDevice(row, viewer)), total, byType };
}

const noSuchDevice = () => new AppError('NOT_FOUND', 'Không tìm thấy thiết bị.');

/** As administrators see it. */
export async function getDevice(db: Queryable, id: string): Promise<Device> {
  const viewer = { isAdmin: true };
  const row = await selectDevices(db, viewer).where('e.id', '=', id).executeTakeFirst();
  if (!row) throw noSuchDevice();
  return toDevice(row, viewer);
}

export const addDevice = (db: Database, device: NewDevice): Promise<Device> =>
  db.transaction().execute(async (trx) => {
    if (device.roomId) await requireRoomInUse(trx, device.roomId);
    const { id } = await trx
      .insertInto('equipment')
      .values({
        equipment_type_id: device.typeId,
        asset_code: device.assetCode,
        name: device.name,
        fixed_room_id: device.roomId ?? null,
        brand: device.brand,
        model: device.model,
        serial_number: device.serialNumber,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
      .catch(explainRefusal);
    return getDevice(trx, id);
  });

/** Changes only the fields that were sent. */
export async function changeDevice(
  db: Queryable,
  id: string,
  { assetCode, name, brand, model, serialNumber }: DeviceChanges,
): Promise<Device> {
  const changed = await db
    .updateTable('equipment')
    .set({
      asset_code: assetCode,
      name,
      brand,
      model,
      serial_number: serialNumber,
      updated_at: sql`now()`,
    })
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
    .catch(explainRefusal);
  if (!changed) throw noSuchDevice();
  return getDevice(db, id);
}

/** Only for `booking`, which locks the device and looks at its schedule first. */
export async function saveDeviceStatus(trx: Queryable, id: string, status: ResourceStatus) {
  await trx
    .updateTable('equipment')
    .set({ status, updated_at: sql`now()` })
    .where('id', '=', id)
    .execute();
}

/** Only for `booking`, like `saveDeviceStatus`. */
export async function saveDeviceRoom(trx: Queryable, id: string, roomId: string | null) {
  await trx
    .updateTable('equipment')
    .set({ fixed_room_id: roomId, updated_at: sql`now()` })
    .where('id', '=', id)
    .execute();
}

/** The lock makes a room that is being retired finish first, so no device ends up in it. */
export async function requireRoomInUse(trx: Queryable, id: string) {
  const room = await trx
    .selectFrom('rooms')
    .select('status')
    .where('id', '=', id)
    .forShare()
    .executeTakeFirst();
  if (!room) throw wrongField('roomId', 'unknown', 'Không tìm thấy phòng.');
  if (room.status === 'INACTIVE') {
    throw new AppError('INVALID_STATE', 'Phòng này đã ngừng dùng, không gắn thiết bị được.');
  }
}

const wrongField = (path: string, reason: string, message: string) =>
  new AppError('VALIDATION_FAILED', message, { fields: [{ path, reason }] });

// Left to the database: checking first would let two people add the same code at the same time.
function explainRefusal(error: unknown): never {
  const rule = error instanceof DatabaseError ? error.constraint : undefined;
  if (rule === 'equipment_asset_code_lower_key') {
    throw wrongField('assetCode', 'taken', 'Mã tài sản đã được dùng.');
  }
  if (rule === 'equipment_serial_number_key') {
    throw wrongField(
      'serialNumber',
      'taken',
      'Số sê-ri đã được dùng cho thiết bị khác của hãng này.',
    );
  }
  if (rule === 'equipment_equipment_type_id_fkey') {
    throw wrongField('typeId', 'unknown', 'Không tìm thấy loại thiết bị.');
  }
  throw error;
}
