import { z } from 'zod';
import type { CurrentUser } from '../identity/sessions.js';
import type { Queryable } from '../platform/database/database.js';
import { requireOwnMeeting } from './availability.js';
import { requireBookingTime, Time } from './booking-time.js';
import { selectFreeDevices } from './free-devices.js';

export const EquipmentAvailabilityQuery = z.strictObject({
  startAt: Time,
  endAt: Time,
  /** The meeting being changed: what it holds counts as free. */
  excludeMeetingId: z.uuid().optional(),
});
export type EquipmentAvailabilityQuery = z.infer<typeof EquipmentAvailabilityQuery>;

export const EquipmentAvailability = z.strictObject({
  types: z.array(z.strictObject({ id: z.uuid(), name: z.string(), free: z.int() })),
  /** Each movable device, for administrators only; never who holds it. */
  devices: z
    .array(
      z.strictObject({
        id: z.uuid(),
        type: z.string(),
        assetCode: z.string(),
        name: z.string(),
        state: z.enum(['FREE', 'BOOKED', 'MAINTENANCE']),
      }),
    )
    .nullable(),
});
export type EquipmentAvailability = z.infer<typeof EquipmentAvailability>;

export async function findEquipment(
  db: Queryable,
  daysAhead: number,
  now: Date,
  user: CurrentUser,
  period: EquipmentAvailabilityQuery,
): Promise<EquipmentAvailability> {
  requireBookingTime({ ...period, now, daysAhead });
  if (period.excludeMeetingId) await requireOwnMeeting(db, user, period.excludeMeetingId);
  const types = await db
    .selectFrom('equipment_types')
    .select(['id', 'name'])
    .orderBy('name')
    .execute();
  const devices = await db
    .selectFrom('equipment as d')
    .innerJoin('equipment_types as t', 't.id', 'd.equipment_type_id')
    .select((eb) => [
      'd.id',
      't.id as typeId',
      't.name as type',
      'd.asset_code as assetCode',
      'd.name',
      'd.status',
      eb('d.id', 'in', selectFreeDevices(db, period).select('e.id')).as('isFree'),
    ])
    .where('d.fixed_room_id', 'is', null)
    .where('d.status', '<>', 'INACTIVE')
    .orderBy('t.name')
    .orderBy('d.asset_code')
    .execute();
  return {
    types: types.map((type) => ({
      ...type,
      free: devices.filter(({ typeId, isFree }) => isFree && typeId === type.id).length,
    })),
    devices: user.roles.includes('ADMIN')
      ? devices.map(({ id, type, assetCode, name, status, isFree }) => ({
          id,
          type,
          assetCode,
          name,
          state: status === 'MAINTENANCE' ? 'MAINTENANCE' : isFree ? 'FREE' : 'BOOKED',
        }))
      : null,
  };
}
