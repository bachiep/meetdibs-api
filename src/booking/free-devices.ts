import { sql } from 'kysely';
import { z } from 'zod';
import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { LONGEST } from './booking-time.js';

export interface EquipmentNeed {
  typeId: string;
  count: number;
}

/** One line for each type of equipment. */
export const equipmentNeeds = <Item extends z.ZodType<EquipmentNeed>>(item: Item) =>
  z
    .array(item)
    .max(20)
    .refine((needs) => new Set(needs.map(({ typeId }) => typeId)).size === needs.length);

export interface Period {
  startAt: Date;
  endAt: Date;
  /** The meeting being moved: its own booking does not count. */
  excludeMeetingId?: string | undefined;
}

export const overlaps = ({ startAt, endAt }: Period) => {
  // meetings_duration_check bounds the index scan. A booking ending at startAt is already free.
  const earliest = new Date(startAt.getTime() - LONGEST);
  return sql<boolean>`b.start_at > ${earliest} AND b.start_at < ${endAt} AND b.end_at > ${startAt}`;
};

/** The movable devices that nobody holds at that time, for searching and for booking alike. */
export const selectFreeDevices = (db: Queryable, period: Period) =>
  db
    .selectFrom('equipment as e')
    .where('e.fixed_room_id', 'is', null)
    .where('e.status', '=', 'ACTIVE')
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('equipment_bookings as b')
            .select('b.id')
            .whereRef('b.equipment_id', '=', 'e.id')
            .where('b.status', '=', sql.lit('RESERVED'))
            .where(overlaps(period))
            .$if(period.excludeMeetingId !== undefined, (own) =>
              own.where('b.meeting_id', '<>', period.excludeMeetingId!),
            ),
        ),
      ),
    );

/** Puts the name of its type on each need. */
export function nameTypes<Type extends { id: string }>(needs: EquipmentNeed[], types: Type[]) {
  return needs.map((need) => {
    const type = types.find(({ id }) => id === need.typeId);
    if (!type) {
      throw new AppError('VALIDATION_FAILED', 'Không tìm thấy loại thiết bị.', {
        fields: [{ path: 'equipment', reason: 'unknown' }],
      });
    }
    return { ...need, type };
  });
}
