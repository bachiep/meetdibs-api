import { expect, it } from 'vitest';
import { rankRooms } from '../../src/booking/rank-rooms.js';
import type { Room } from '../../src/catalog/rooms.js';

const room = (
  id: number,
  name: string,
  capacity: number,
  ...builtIn: [string, number][]
): Room => ({
  id: `0198f3a0-0000-7000-8000-00000000000${id}`,
  name,
  capacity,
  location: null,
  description: null,
  status: 'ACTIVE',
  equipment: builtIn.map(([type, count]) => ({ type, count })),
});

const ROOMS = [
  room(1, 'Đa Năng', 6, ['Máy chiếu', 1]),
  room(2, 'Hoa Đào', 6, ['Máy chiếu', 1]),
  room(3, 'An', 6),
  room(4, 'Dâu', 6, ['Máy chiếu', 1]),
  room(5, 'Hoa Dâu', 6, ['Máy chiếu', 2]),
  room(6, 'An', 6),
  room(7, 'Nhỏ', 4),
];
const NEED = [{ type: 'Máy chiếu', count: 2, free: 2 }];

it('TC-2-55 AC-US26-02 gives the same order whatever order the rooms come in', () => {
  // Nhỏ is the smallest; Hoa Dâu needs nothing; the next three need one, An needs two.
  const expected = ['Nhỏ 7', 'Hoa Dâu 5', 'Dâu 4', 'Đa Năng 1', 'Hoa Đào 2', 'An 3', 'An 6'];
  for (let turn = 0; turn < 10; turn++) {
    const shuffled = [...ROOMS.slice(turn % 7), ...ROOMS.slice(0, turn % 7)];
    if (turn >= 7) shuffled.reverse();
    const names = rankRooms(shuffled, NEED).map(({ name, id }) => `${name} ${id.at(-1)}`);
    expect(names).toEqual(expected);
  }
});

it('TC-2-54 AC-US26-04 leaves out a room when too few devices are free', () => {
  const found = rankRooms(ROOMS, [{ type: 'Máy chiếu', count: 2, free: 1 }]);
  expect(found.map(({ name }) => name)).toEqual(['Hoa Dâu', 'Dâu', 'Đa Năng', 'Hoa Đào']);
});
