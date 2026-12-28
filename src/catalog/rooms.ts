import { jsonArrayFrom } from 'kysely/helpers/postgres';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import type { PageQuery } from '../platform/http/page.js';

const RoomStatus = z.enum(['ACTIVE', 'MAINTENANCE', 'INACTIVE']);

export const Room = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  location: z.string().nullable(),
  capacity: z.int(),
  description: z.string().nullable(),
  status: RoomStatus,
  /** Built-in devices that work, counted by type. */
  equipment: z.array(z.strictObject({ type: z.string(), count: z.int() })),
});
export type Room = z.infer<typeof Room>;
export const RoomList = z.strictObject({ items: z.array(Room), total: z.int() });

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

export async function getRoom(db: Queryable, viewer: Viewer, id: string): Promise<Room> {
  const room = await selectRooms(db, viewer).where('r.id', '=', id).executeTakeFirst();
  if (!room) throw new AppError('NOT_FOUND', 'Không tìm thấy phòng.');
  return room;
}
