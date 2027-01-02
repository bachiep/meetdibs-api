import { sql } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { DatabaseError } from 'pg';
import { z } from 'zod';
import { recordAudit } from '../identity/audit-log.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import type { PageQuery } from '../platform/http/page.js';

/** Shared by rooms and equipment. */
export const ResourceStatus = z.enum(['ACTIVE', 'MAINTENANCE', 'INACTIVE']);
export type ResourceStatus = z.infer<typeof ResourceStatus>;

export const Room = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  location: z.string().nullable(),
  capacity: z.int(),
  description: z.string().nullable(),
  status: ResourceStatus,
  /** Built-in devices that work, counted by type. */
  equipment: z.array(z.strictObject({ type: z.string(), count: z.int() })),
});
export type Room = z.infer<typeof Room>;
export const RoomList = z.strictObject({ items: z.array(Room), total: z.int() });

export const NewRoom = z.strictObject({
  name: z.string().trim().min(1).max(100),
  capacity: z.int().min(1).max(1000),
  location: z.string().trim().min(1).max(200).nullable().optional(),
  description: z.string().trim().min(1).max(1000).nullable().optional(),
});
export type NewRoom = z.infer<typeof NewRoom>;
export const RoomChanges = NewRoom.partial().refine((changes) =>
  Object.values(changes).some((value) => value !== undefined),
);
export type RoomChanges = z.infer<typeof RoomChanges>;

/** Retired rooms are for administrators only; anyone else is told they do not exist. */
interface Viewer {
  seesRetired: boolean;
}

const visibleRooms = (db: Queryable, { seesRetired }: Viewer) =>
  db
    .selectFrom('rooms as r')
    .$if(!seesRetired, (query) => query.where('r.status', '<>', 'INACTIVE'));

// The check-in code is left out on purpose: whoever reads it could check in from anywhere.
const selectRooms = (db: Queryable, viewer: Viewer) =>
  visibleRooms(db, viewer).select((eb) => [
    'r.id',
    'r.name',
    'r.location',
    'r.capacity',
    'r.description',
    eb.ref('r.status').$castTo<Room['status']>().as('status'),
    jsonArrayFrom(
      eb
        .selectFrom('equipment as e')
        .innerJoin('equipment_types as t', 't.id', 'e.equipment_type_id')
        .select((device) => [
          't.name as type',
          device.cast<number>(device.fn.countAll(), 'integer').as('count'),
        ])
        .whereRef('e.fixed_room_id', '=', 'r.id')
        .where('e.status', '=', 'ACTIVE')
        .groupBy('t.name')
        .orderBy('t.name'),
    ).as('equipment'),
  ]);

/** Rooms that are not retired, for `booking` to show with their meetings. */
export const selectRoomsInUse = (db: Queryable) => selectRooms(db, { seesRetired: false });

/** Rooms that take new meetings, for `booking` to narrow down and put in order. */
export const selectOpenRooms = (db: Queryable) =>
  selectRoomsInUse(db).where('r.status', '=', 'ACTIVE');

export async function listRooms(
  db: Queryable,
  viewer: Viewer,
  { page, pageSize }: PageQuery,
): Promise<z.infer<typeof RoomList>> {
  const [items, count] = await Promise.all([
    selectRooms(db, viewer)
      .orderBy('r.name')
      .orderBy('r.id')
      .limit(pageSize)
      .offset((page - 1) * pageSize)
      .execute(),
    visibleRooms(db, viewer)
      .select((eb) => eb.cast<number>(eb.fn.countAll(), 'integer').as('total'))
      .executeTakeFirstOrThrow(),
  ]);
  return { items, total: count.total };
}

const noSuchRoom = () => new AppError('NOT_FOUND', 'Không tìm thấy phòng.');

export async function getRoom(db: Queryable, viewer: Viewer, id: string): Promise<Room> {
  const room = await selectRooms(db, viewer).where('r.id', '=', id).executeTakeFirst();
  if (!room) throw noSuchRoom();
  return room;
}

// The company row serializes additions and reactivations even when there are no rooms yet.
export async function lockRoomQuota(trx: Queryable) {
  const company = await trx
    .selectFrom('companies')
    .select('max_rooms')
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow();
  return company.max_rooms;
}

export async function requireRoomSlot(trx: Queryable, maxRooms: number) {
  const { used } = await trx
    .selectFrom('rooms')
    .select((eb) => eb.fn.countAll<string>().as('used'))
    .where('status', '<>', 'INACTIVE')
    .executeTakeFirstOrThrow();
  if (Number(used) >= maxRooms) {
    throw new AppError('QUOTA_REACHED', 'Công ty đã hết chỗ, không thể thêm phòng.', {
      remaining: 0,
    });
  }
}

export async function addRoom(db: Database, room: NewRoom): Promise<Room> {
  return db.transaction().execute(async (trx) => {
    const maxRooms = await lockRoomQuota(trx);
    await requireRoomSlot(trx, maxRooms);
    const { id } = await trx
      .insertInto('rooms')
      .values(room)
      .returning('id')
      .executeTakeFirstOrThrow()
      .catch(refuseTakenName);
    return getRoom(trx, { seesRetired: true }, id);
  });
}

/** Changes only the fields that were sent. */
export async function changeRoom(db: Queryable, id: string, changes: RoomChanges): Promise<Room> {
  const changed = await db
    .updateTable('rooms')
    .set({ ...changes, updated_at: sql`now()` })
    .where('id', '=', id)
    .returning('id')
    .executeTakeFirst()
    .catch(refuseTakenName);
  if (!changed) throw noSuchRoom();
  return getRoom(db, { seesRetired: true }, id);
}

export const CheckInCode = z.strictObject({ code: z.string() });

/** For administrators only, to print it. */
export async function readCheckInCode(db: Queryable, id: string) {
  const room = await db
    .selectFrom('rooms')
    .select('check_in_code as code')
    .where('id', '=', id)
    .executeTakeFirst();
  if (!room) throw noSuchRoom();
  return room;
}

/** From now on the printed code no longer works. */
export const changeCheckInCode = (db: Database, actorId: string, id: string) =>
  db.transaction().execute(async (trx) => {
    const room = await trx
      .updateTable('rooms')
      .set({ check_in_code: sql`DEFAULT`, updated_at: sql`now()` })
      .where('id', '=', id)
      .returning('check_in_code as code')
      .executeTakeFirst();
    if (!room) throw noSuchRoom();
    await recordAudit(trx, {
      actorId,
      action: 'CHECK_IN_CODE_CHANGED',
      targetType: 'ROOM',
      targetId: id,
      details: {},
    });
    return room;
  });

/** Only for `booking`, which locks the room and looks at its schedule first. */
export async function saveRoomStatus(trx: Queryable, id: string, status: ResourceStatus) {
  await trx
    .updateTable('rooms')
    .set({ status, updated_at: sql`now()` })
    .where('id', '=', id)
    .execute();
}

// Left to the database: checking first would let two people add the same name at the same time.
function refuseTakenName(error: unknown): never {
  if (error instanceof DatabaseError && error.constraint === 'rooms_name_lower_key') {
    throw new AppError('VALIDATION_FAILED', 'Tên phòng đã được dùng.', {
      fields: [{ path: 'name', reason: 'taken' }],
    });
  }
  throw error;
}
