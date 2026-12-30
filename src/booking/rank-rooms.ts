import { z } from 'zod';
import { Room } from '../catalog/rooms.js';

const Devices = z.array(z.strictObject({ type: z.string(), count: z.int() }));

/** A room with where each requested device comes from, for the web app to explain. */
export const Suggestion = Room.extend({ builtIn: Devices, toBring: Devices });
export type Suggestion = z.infer<typeof Suggestion>;

export interface Need {
  type: string;
  count: number;
  /** Movable devices of this type that nobody else holds at that time. */
  free: number;
}

const byName = new Intl.Collator('vi').compare;
const total = (devices: z.infer<typeof Devices>) =>
  devices.reduce((sum, { count }) => sum + count, 0);

/** Keeps the rooms that can have every device, best fit first; the order never depends on input. */
export function rankRooms(rooms: Room[], needs: Need[]): Suggestion[] {
  return rooms
    .flatMap((room) => {
      const split = needs.map(({ type, count, free }) => {
        const inRoom = room.equipment.find((device) => device.type === type)?.count ?? 0;
        const builtIn = Math.min(count, inRoom);
        return { type, builtIn, toBring: count - builtIn, free };
      });
      if (split.some(({ toBring, free }) => toBring > free)) return [];
      const devices = (from: 'builtIn' | 'toBring') =>
        split
          .filter((item) => item[from] > 0)
          .map((item) => ({ type: item.type, count: item[from] }));
      return [{ ...room, builtIn: devices('builtIn'), toBring: devices('toBring') }];
    })
    .sort(
      (a, b) =>
        a.capacity - b.capacity ||
        total(a.toBring) - total(b.toBring) ||
        byName(a.name, b.name) ||
        (a.id < b.id ? -1 : 1),
    );
}
