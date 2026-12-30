import type { Moment } from '../../src/booking/moment.js';

const MINUTE = 60_000;

/** A moment under the usual rules, by default with the system up since the day before. */
export const momentAt = (
  now: Date,
  runningSince = new Date(now.getTime() - 24 * 60 * MINUTE),
): Moment => ({ now, runningSince, opensBefore: 10 * MINUTE, grace: 15 * MINUTE });
