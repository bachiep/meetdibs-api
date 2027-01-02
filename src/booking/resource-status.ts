import { z } from 'zod';
import {
  getDevice,
  requireRoomInUse,
  saveDeviceRoom,
  saveDeviceStatus,
  type Device,
} from '../catalog/equipment.js';
import {
  getRoom,
  lockRoomQuota,
  requireRoomSlot,
  ResourceStatus,
  saveRoomStatus,
  type Room,
} from '../catalog/rooms.js';
import { recordAudit } from '../identity/audit-log.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { meetingsCountingOn, type Resource } from './maintenance.js';
import { notifyOfMaintenance } from './notify.js';
import {
  upcomingInRoom,
  upcomingWithDevice,
  type UpcomingBookings,
  type UpcomingQuery,
} from './upcoming.js';

export const NewStatus = z.strictObject({ status: ResourceStatus });
export type NewStatus = z.infer<typeof NewStatus>;
export const NewDeviceRoom = z.strictObject({ roomId: z.uuid().nullable() });
export type NewDeviceRoom = z.infer<typeof NewDeviceRoom>;

const ADMIN_VIEW = { seesRetired: true };

export async function affectedByRoom(
  db: Queryable,
  now: Date,
  id: string,
  query: UpcomingQuery,
): Promise<UpcomingBookings> {
  await getRoom(db, ADMIN_VIEW, id);
  return upcomingInRoom(db, now, id, query);
}

/** A built-in device affects every meeting in its room (BR-28). */
export async function affectedByDevice(
  db: Queryable,
  now: Date,
  id: string,
): Promise<UpcomingBookings> {
  const { room } = await getDevice(db, id);
  return room ? upcomingInRoom(db, now, room.id) : upcomingWithDevice(db, now, id);
}

// Booking locks the same rows before it writes. Whoever comes second waits, then sees the result.
// `getRoom` and `getDevice` run after the lock, so they read what is really there.
const lock = (trx: Queryable, table: 'rooms' | 'equipment', id: string) =>
  trx.selectFrom(table).select('id').where('id', '=', id).forNoKeyUpdate().execute();

export const setRoomStatus = (
  db: Database,
  now: Date,
  actorId: string,
  id: string,
  { status }: NewStatus,
): Promise<Room> =>
  db.transaction().execute(async (trx) => {
    const maxRooms = await lockRoomQuota(trx);
    await lock(trx, 'rooms', id);
    const room = await getRoom(trx, ADMIN_VIEW, id);
    if (room.status === status) return room;
    if (room.status === 'INACTIVE') await requireRoomSlot(trx, maxRooms);
    if (status === 'INACTIVE') refuseIfBooked(await upcomingInRoom(trx, now, id));
    await saveRoomStatus(trx, id, status);
    if (status === 'MAINTENANCE') {
      const organizers = await organizersToTell(trx, now, actorId, { roomId: id });
      await notifyOfMaintenance(trx, now, organizers, 'ROOM_IN_MAINTENANCE', id);
    }
    await recordAudit(trx, {
      actorId,
      action: 'ROOM_STATUS_CHANGED',
      targetType: 'ROOM',
      targetId: id,
      details: { from: room.status, to: status },
    });
    return { ...room, status };
  });

export const setDeviceStatus = (
  db: Database,
  now: Date,
  actorId: string,
  id: string,
  { status }: NewStatus,
): Promise<Device> =>
  db.transaction().execute(async (trx) => {
    await lock(trx, 'equipment', id);
    const device = await getDevice(trx, id);
    if (device.status === status) return device;
    if (status === 'INACTIVE') refuseIfBooked(await upcomingWithDevice(trx, now, id));
    await saveDeviceStatus(trx, id, status);
    if (status === 'MAINTENANCE') {
      const organizers = await organizersToTell(trx, now, actorId, { deviceId: id });
      await notifyOfMaintenance(trx, now, organizers, 'DEVICE_IN_MAINTENANCE', id);
    }
    await recordAudit(trx, {
      actorId,
      action: 'EQUIPMENT_STATUS_CHANGED',
      targetType: 'EQUIPMENT',
      targetId: id,
      details: { from: device.status, to: status },
    });
    return { ...device, status };
  });

/** Builds a device into a room, or with `null` lets it move around again. */
export const setDeviceRoom = (
  db: Database,
  now: Date,
  id: string,
  { roomId }: NewDeviceRoom,
): Promise<Device> =>
  db.transaction().execute(async (trx) => {
    if (roomId) await requireRoomInUse(trx, roomId); // room before device, like booking
    await lock(trx, 'equipment', id);
    const device = await getDevice(trx, id);
    if ((device.room?.id ?? null) === roomId) return device;
    refuseIfBooked(await upcomingWithDevice(trx, now, id));
    await saveDeviceRoom(trx, id, roomId);
    return getDevice(trx, id);
  });

async function organizersToTell(trx: Queryable, now: Date, actorId: string, resource: Resource) {
  const meetings = await meetingsCountingOn(trx, now, resource).execute();
  const organizers = new Set(meetings.map(({ organizerId }) => organizerId));
  organizers.delete(actorId);
  return [...organizers];
}

function refuseIfBooked(upcoming: UpcomingBookings) {
  if (upcoming.total === 0) return;
  throw new AppError(
    'HAS_UPCOMING_BOOKINGS',
    `Còn ${upcoming.total} cuộc họp chưa kết thúc nên chưa làm được.`,
    upcoming,
  );
}
