import { describe, expect, it } from 'vitest';
import { checkBookingTime } from '../../src/booking/booking-time.js';

/** Vietnam time, for example `2026-12-29 09:00`. */
const at = (time: string) => new Date(`${time.replace(' ', 'T')}+07:00`);

const check = (start: string, end: string, now = '2026-12-28 14:03') =>
  checkBookingTime({ startAt: at(start), endAt: at(end), now: at(now), daysAhead: 90 });

const problem = (path: 'startAt' | 'endAt', reason: string) => [{ path, reason }];

describe('AC-US07-03 when a meeting may take place', () => {
  it.each([
    ['13:45', problem('startAt', 'IN_PAST')],
    ['14:00', []],
    ['14:15', []],
  ])('TC-2-33 at 14:03, starting at %s', (start, expected) => {
    expect(check(`2026-12-28 ${start}`, '2026-12-28 15:00')).toEqual(expected);
  });

  it.each([
    ['14:00', problem('startAt', 'IN_PAST')],
    ['14:15', []],
  ])('TC-2-34 at 14:15 sharp, starting at %s', (start, expected) => {
    expect(check(`2026-12-28 ${start}`, '2026-12-28 15:00', '2026-12-28 14:15')).toEqual(expected);
  });

  it.each([
    ['08:30', problem('endAt', 'TOO_SHORT')],
    ['09:00', problem('endAt', 'TOO_SHORT')],
    ['09:15', []],
    ['17:00', []],
    ['17:15', problem('endAt', 'TOO_LONG')],
  ])('TC-2-35 from 09:00 to %s', (end, expected) => {
    expect(check('2026-12-29 09:00', `2026-12-29 ${end}`)).toEqual(expected);
  });

  it.each([
    ['09:10', '10:00', 'startAt'],
    ['09:00', '09:50', 'endAt'],
    ['09:00:30', '10:00', 'startAt'],
  ] as const)('TC-2-36 from %s to %s is not on the quarter', (start, end, path) => {
    expect(check(`2026-12-29 ${start}`, `2026-12-29 ${end}`)).toEqual(problem(path, 'NOT_QUARTER'));
  });

  it('TC-2-37 counts 90 days by the Vietnamese day of the start', () => {
    expect(check('2027-03-28 23:45', '2027-03-29 00:45')).toEqual([]);
    expect(check('2027-03-29 00:00', '2027-03-29 01:00')).toEqual(problem('startAt', 'TOO_FAR'));
  });

  it('TC-2-37 moves on at midnight in Vietnam, not in UTC', () => {
    const start = ['2027-03-29 00:00', '2027-03-29 01:00'] as const;
    expect(check(...start, '2026-12-28 23:59')).toEqual(problem('startAt', 'TOO_FAR'));
    expect(check(...start, '2026-12-29 00:00')).toEqual([]);
    expect(check('2026-12-29 00:00', '2026-12-29 01:00', '2026-12-28 23:50')).toEqual([]);
  });

  it('names every problem at once', () => {
    expect(check('2026-12-28 09:10', '2026-12-28 09:20')).toEqual([
      { path: 'startAt', reason: 'NOT_QUARTER' },
      { path: 'endAt', reason: 'NOT_QUARTER' },
      { path: 'startAt', reason: 'IN_PAST' },
      { path: 'endAt', reason: 'TOO_SHORT' },
    ]);
  });
});
