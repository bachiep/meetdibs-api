import { sql } from 'kysely';
import { DatabaseError } from 'pg';
import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { nameTypes, selectFreeDevices, type EquipmentNeed, type Period } from './free-devices.js';

export interface LockedRoom {
  id: string;
  name: string;
  status: string;
  capacity: number;
}

/** Locks the rooms in one order, whoever asks, and answers in the order they were asked for. */
export async function lockRooms(trx: Queryable, ids: string[]): Promise<LockedRoom[]> {
  const rooms = await trx
    .selectFrom('rooms')
    .select(['id', 'name', 'status', 'capacity'])
    .where('id', 'in', ids)
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
  return ids.map((id) => {
    const room = rooms.find((locked) => locked.id === id);
    if (!room) throw new AppError('NOT_FOUND', 'Không tìm thấy phòng.');
    return room;
  });
}

export function requireOpen(room: LockedRoom) {
  if (room.status === 'ACTIVE') return;
  throw new AppError('ROOM_UNAVAILABLE', 'Phòng này đang không nhận đặt.', { reason: 'CLOSED' });
}

export function requireSeats({ capacity }: LockedRoom, attendees: number) {
  if (attendees <= capacity) return;
  throw new AppError('CAPACITY_EXCEEDED', `Phòng này chỉ có ${capacity} chỗ.`, { capacity });
}

// Left to the database: it refuses an overlap even when some other code forgets to lock the room.
export function refuseBookedRoom(error: unknown): never {
  if (error instanceof DatabaseError && error.constraint === 'room_bookings_no_overlap') {
    throw new AppError('ROOM_UNAVAILABLE', 'Phòng vừa có người đặt trong khung giờ này.', {
      reason: 'BOOKED',
    });
  }
  throw error;
}

/**
 * Holds a free device for each one asked, or says which types do not have enough. The devices in
 * `preferred` are taken first while they are free.
 */
export async function holdDevices(
  trx: Queryable,
  meetingId: string,
  period: Period,
  equipment: EquipmentNeed[],
  preferred: string[] = [],
) {
  if (equipment.length === 0) return;
  const typeIds = equipment.map(({ typeId }) => typeId);
  // People who want the same type wait here, so each of them sees what the one before took.
  const types = await trx
    .selectFrom('equipment_types')
    .select(['id', 'name'])
    .where('id', 'in', typeIds)
    .orderBy('id')
    .forNoKeyUpdate()
    .execute();
  const needs = nameTypes(equipment, types);
  // All the free ones, not only as many as needed: one of them may be going to maintenance.
  const free = await selectFreeDevices(trx, period)
    .select(['e.id', 'e.equipment_type_id'])
    .where('e.equipment_type_id', 'in', typeIds)
    .orderBy('e.id')
    .forNoKeyUpdate()
    .execute();
  const isPreferred = ({ id }: { id: string }) => preferred.includes(id);
  const inOrder = [...free.filter(isPreferred), ...free.filter((device) => !isPreferred(device))];
  const split = needs.map(({ type, count }) => ({
    type,
    count,
    devices: inOrder.filter((device) => device.equipment_type_id === type.id),
  }));
  const missing = split
    .filter(({ count, devices }) => devices.length < count)
    .map(({ type, count, devices }) => ({
      typeId: type.id,
      type: type.name,
      asked: count,
      free: devices.length,
    }));
  if (missing.length > 0) {
    const left = missing.map((item) => `${item.type} còn ${item.free}`).join(', ');
    throw new AppError('EQUIPMENT_UNAVAILABLE', `Không đủ thiết bị trong khung giờ này: ${left}.`, {
      missing,
    });
  }
  await trx
    .insertInto('equipment_bookings')
    .values(
      split.flatMap(({ count, devices }) =>
        devices.slice(0, count).map(({ id }) => ({
          meeting_id: meetingId,
          equipment_id: id,
          start_at: period.startAt,
          end_at: period.endAt,
        })),
      ),
    )
    // The meeting may have held this device before and let it go.
    .onConflict((conflict) =>
      conflict
        .constraint('equipment_bookings_meeting_equipment_key')
        .doUpdateSet({ status: 'RESERVED', updated_at: sql`now()` }),
    )
    .execute();
}

/** Lets go of every device of a meeting and says which ones it held. */
export async function releaseDevices(trx: Queryable, meetingId: string): Promise<string[]> {
  const released = await trx
    .updateTable('equipment_bookings')
    .set({ status: 'RELEASED', updated_at: sql`now()` })
    .where('meeting_id', '=', meetingId)
    .where('status', '=', 'RESERVED')
    .returning('equipment_id')
    .execute();
  return released.map(({ equipment_id }) => equipment_id);
}
