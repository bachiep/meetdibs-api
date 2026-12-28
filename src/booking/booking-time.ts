const MINUTE = 60_000;
const QUARTER = 15 * MINUTE;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const SHORTEST = QUARTER;
const LONGEST = 8 * HOUR;
const DAYS_AHEAD = 90;

export interface BookingTimeProblem {
  path: 'startAt' | 'endAt';
  reason: 'NOT_QUARTER' | 'IN_PAST' | 'TOO_FAR' | 'TOO_SHORT' | 'TOO_LONG';
}

// Vietnam is a whole seven hours ahead all year, so its quarters are those of UTC.
const quarterOf = (time: Date) => Math.floor(time.getTime() / QUARTER) * QUARTER;
const dayInVietnam = (time: Date) => Math.floor((time.getTime() + 7 * HOUR) / DAY);

/** BR-01, BR-02, BR-20. The quarter going on now still counts as the present. */
export function checkBookingTime(input: {
  startAt: Date;
  endAt: Date;
  now: Date;
}): BookingTimeProblem[] {
  const { startAt, endAt, now } = input;
  const length = endAt.getTime() - startAt.getTime();
  const rules: [isBroken: boolean, problem: BookingTimeProblem][] = [
    [quarterOf(startAt) !== startAt.getTime(), { path: 'startAt', reason: 'NOT_QUARTER' }],
    [quarterOf(endAt) !== endAt.getTime(), { path: 'endAt', reason: 'NOT_QUARTER' }],
    [startAt.getTime() < quarterOf(now), { path: 'startAt', reason: 'IN_PAST' }],
    [
      dayInVietnam(startAt) - dayInVietnam(now) > DAYS_AHEAD,
      { path: 'startAt', reason: 'TOO_FAR' },
    ],
    [length < SHORTEST, { path: 'endAt', reason: 'TOO_SHORT' }],
    [length > LONGEST, { path: 'endAt', reason: 'TOO_LONG' }],
  ];
  return rules.flatMap(([isBroken, problem]) => (isBroken ? [problem] : []));
}
