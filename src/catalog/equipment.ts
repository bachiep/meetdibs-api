import { sql } from 'kysely';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { PageQuery } from '../platform/http/page.js';
import { ResourceStatus } from './rooms.js';

const Named = z.strictObject({ id: z.uuid(), name: z.string() });

export const EquipmentTypeList = z.strictObject({ items: z.array(Named) });

export const Device = z.strictObject({
  id: z.uuid(),
  type: Named,
  assetCode: z.string(),
  name: z.string(),
  /** The room it is built into; `null` for a device that moves around. */
  room: Named.nullable(),
  status: ResourceStatus,
});
export type Device = z.infer<typeof Device>;
export const DeviceList = z.strictObject({
  items: z.array(Device),
  total: z.int(),
  /** Every kind, also with none: how many devices match `q`, whichever kind is chosen. */
  byType: z.array(z.strictObject({ typeId: z.uuid(), count: z.int() })),
});

export const DeviceQuery = PageQuery.extend({
  /** A part of the name or the asset code. */
  q: z.string().trim().max(100).default(''),
  typeId: z.uuid().optional(),
});
export type DeviceQuery = z.infer<typeof DeviceQuery>;

const assetCode = z.string().trim().min(1).max(50);
const name = z.string().trim().min(1).max(100);

export const NewDevice = z.strictObject({
  typeId: z.uuid(),
  assetCode,
  name,
  roomId: z.uuid().nullable().optional(),
});
export type NewDevice = z.infer<typeof NewDevice>;
// Kind, room and status are left out: meetings may already count on them.
export const DeviceChanges = z
  .strictObject({ assetCode: assetCode.optional(), name: name.optional() })
  .refine((changes) => Object.values(changes).some((value) => value !== undefined));
export type DeviceChanges = z.infer<typeof DeviceChanges>;

/** Retired devices, and devices in retired rooms, are for administrators only. */
interface Viewer {
  seesRetired: boolean;
}

export async function listEquipmentTypes(
  db: Queryable,
): Promise<z.infer<typeof EquipmentTypeList>> {
  const items = await db
    .selectFrom('equipment_types')
    .select(['id', 'name'])
    .orderBy('name')
    .execute();
  return { items };
}

const visibleDevices = (db: Queryable, { seesRetired }: Viewer, q = '') =>
  db
    .selectFrom('equipment as e')
    .innerJoin('equipment_types as t', 't.id', 'e.equipment_type_id')
    .leftJoin('rooms as r', 'r.id', 'e.fixed_room_id')
    .$if(!seesRetired, (query) =>
      query
        .where('e.status', '<>', 'INACTIVE')
        .where((eb) => eb.or([eb('r.id', 'is', null), eb('r.status', '<>', 'INACTIVE')])),
    )
    // Not LIKE: % and _ are looked for as they are.
    .$if(q !== '', (query) =>
      query.where(
        sql<boolean>`(strpos(lower(e.name), lower(${q})) > 0
          OR strpos(lower(e.asset_code), lower(${q})) > 0)`,
      ),
    );

const selectDevices = (db: Queryable, viewer: Viewer, q?: string) =>
  visibleDevices(db, viewer, q).select((eb) => [
    'e.id',
    't.id as type_id',
    't.name as type_name',
    'e.asset_code',
    'e.name',
    'r.id as room_id',
    'r.name as room_name',
    eb.ref('e.status').$castTo<Device['status']>().as('status'),
  ]);

type Row = Awaited<ReturnType<ReturnType<typeof selectDevices>['executeTakeFirstOrThrow']>>;
const toDevice = (row: Row): Device => ({
  id: row.id,
  type: { id: row.type_id, name: row.type_name },
  assetCode: row.asset_code,
  name: row.name,
  room:
    row.room_id !== null && row.room_name !== null
      ? { id: row.room_id, name: row.room_name }
      : null,
  status: row.status,
});

export async function listDevices(
  db: Queryable,
  viewer: Viewer,
  { page, pageSize, q, typeId }: DeviceQuery,
): Promise<z.infer<typeof DeviceList>> {
  const [rows, byType] = await Promise.all([
    selectDevices(db, viewer, q)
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
        visibleDevices(db, viewer, q).select(['e.id', 'e.equipment_type_id']).as('d'),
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
  return { items: rows.map(toDevice), total, byType };
}

const noSuchDevice = () => new AppError('NOT_FOUND', 'Không tìm thấy thiết bị.');

export async function getDevice(db: Queryable, id: string): Promise<Device> {
  const row = await selectDevices(db, { seesRetired: true })
    .where('e.id', '=', id)
    .executeTakeFirst();
  if (!row) throw noSuchDevice();
  return toDevice(row);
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
  { assetCode, name }: DeviceChanges,
): Promise<Device> {
  const changed = await db
    .updateTable('equipment')
    .set({ asset_code: assetCode, name, updated_at: sql`now()` })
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
  if (rule === 'equipment_equipment_type_id_fkey') {
    throw wrongField('typeId', 'unknown', 'Không tìm thấy loại thiết bị.');
  }
  throw error;
}
