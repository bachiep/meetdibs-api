import { expect, it } from 'vitest';
import { meetingState } from '../../src/booking/meeting-state.js';

const at = (time: string) => new Date(`2026-12-29T${time}:00+07:00`);

it.each([
  ['SCHEDULED', 'CONFIRMED', '08:59', 'UPCOMING'],
  ['SCHEDULED', 'CONFIRMED', '09:00', 'AWAITING_CHECK_IN'],
  ['SCHEDULED', 'CHECKED_IN', '08:56', 'CHECKED_IN'],
  ['SCHEDULED', 'CHECKED_IN', '09:05', 'IN_PROGRESS'],
  ['SCHEDULED', 'CHECKED_IN', '10:00', 'ENDED'],
  ['SCHEDULED', 'CONFIRMED', '10:00', 'ENDED'],
  ['SCHEDULED', 'CHECKED_OUT', '09:30', 'ENDED'],
  ['SCHEDULED', 'NO_SHOW', '09:30', 'NO_SHOW'],
  ['SCHEDULED', 'NO_SHOW', '10:30', 'NO_SHOW'],
  ['CANCELLED', 'CANCELLED', '10:30', 'CANCELLED'],
] as const)('TC-3-43 AC-KT12-01 %s, %s at %s is %s', (status, bookingStatus, time, state) => {
  const meeting = { status, bookingStatus, startAt: at('09:00'), endAt: at('10:00') };
  expect(meetingState(meeting, at(time))).toBe(state);
});
