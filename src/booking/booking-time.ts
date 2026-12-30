import { z } from 'zod';
import { AppError } from '../platform/errors.js';

const MINUTE = 60_000;
export const QUARTER = 15 * MINUTE;
const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

const SHORTEST = QUARTER;
export const LONGEST = 8 * HOUR;

export const Time = z.iso.datetime({ offset: true }).transform((text) => new Date(text));

/** Midnight in Vietnam at the start of a date such as `2026-12-29`. */
export const startOfDay = (date: string) => new Date(`${date}T00:00:00+07:00`);

export interface BookingTimeProblem {
  path: 'startAt' | 'endAt';
  reason: 'NOT_QUARTER' | 'IN_PAST' | 'TOO_FAR' | 'TOO_SHORT' | 'TOO_LONG';
}

// Vietnam is a whole seven hours ahead all year, so its quarters are those of UTC.
export const quarterOf = (time: Date) => Math.floor(time.getTime() / QUARTER) * QUARTER;
const dayInVietnam = (time: Date) => Math.floor((time.getTime() + 7 * HOUR) / DAY);

interface BookingTime {
  startAt: Date;
  endAt: Date;
  now: Date;
  daysAhead: number;
}

/** BR-01, BR-02, BR-20. The quarter going on now still counts as the present. */
export function checkBookingTime(input: BookingTime): BookingTimeProblem[] {
  const { startAt, endAt, now, daysAhead } = input;
  const length = endAt.getTime() - startAt.getTime();
  const rules: [isBroken: boolean, problem: BookingTimeProblem][] = [
    [quarterOf(startAt) !== startAt.getTime(), { path: 'startAt', reason: 'NOT_QUARTER' }],
    [quarterOf(endAt) !== endAt.getTime(), { path: 'endAt', reason: 'NOT_QUARTER' }],
    [startAt.getTime() < quarterOf(now), { path: 'startAt', reason: 'IN_PAST' }],
    [dayInVietnam(startAt) - dayInVietnam(now) > daysAhead, { path: 'startAt', reason: 'TOO_FAR' }],
    [length < SHORTEST, { path: 'endAt', reason: 'TOO_SHORT' }],
    [length > LONGEST, { path: 'endAt', reason: 'TOO_LONG' }],
  ];
  return rules.flatMap(([isBroken, problem]) => (isBroken ? [problem] : []));
}

export function requireBookingTime(input: BookingTime) {
  const fields = checkBookingTime(input);
  if (fields.length === 0) return;
  throw new AppError('VALIDATION_FAILED', 'Khung giờ này không đặt được.', { fields });
}
