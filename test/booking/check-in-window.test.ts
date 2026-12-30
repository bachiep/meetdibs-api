import { describe, expect, it } from 'vitest';
import { checkInWindow, isReleasable } from '../../src/booking/check-in-window.js';
import { at } from '../support/meeting-app.js';
import { momentAt } from '../support/moment.js';

const YESTERDAY = '2026-12-28 09:00';

const booking = (booked: string, start: string, end: string) => ({
  startAt: new Date(at(start)),
  endAt: new Date(at(end)),
  bookedAt: new Date(at(booked)),
});
const moment = (now: string, runningSince = YESTERDAY) =>
  momentAt(new Date(at(now)), new Date(at(runningSince)));
const window = (...[facts, when]: Parameters<typeof checkInWindow>) => {
  const { opensAt, deadline } = checkInWindow(facts, when);
  return [opensAt, deadline].map((time) => time.toISOString());
};
const times = (...list: string[]) => list.map((time) => new Date(at(time)).toISOString());

describe('BR-03 BR-04 BR-21 when a room can be checked in to', () => {
  it.each([
    ['14:10', '15:00', '14:25'],
    ['14:14', '15:00', '14:29'],
    ['14:14', '14:15', '14:15'],
    [YESTERDAY, '14:15', '14:15'],
    [YESTERDAY, '15:00', '14:15'],
  ])('TC-5-05 TC-3-74 AC-KT04-06 booked at %s, until %s: until %s', (booked, end, deadline) => {
    expect(window(booking(booked, '14:00', end), moment('13:00'))).toEqual(
      times('13:50', deadline),
    );
  });

  it('BR-27 gives fifteen minutes more after the system was down, never past the end', () => {
    const m4 = booking(YESTERDAY, '14:00', '15:00');
    expect(window(m4, moment('14:20', '14:20'))).toEqual(times('13:50', '14:35'));
    expect(window(m4, moment('14:50', '14:50'))).toEqual(times('13:50', '15:00'));
  });

  it.each([
    ['at the deadline', '14:15', YESTERDAY, '15:00', true],
    ['just before it', '14:14:59', YESTERDAY, '15:00', false],
    ['when the deadline is the end, a little after', '14:15:20', YESTERDAY, '14:15', true],
    ['too soon after the system was down', '14:34:59', '14:20', '15:00', false],
    ['long enough after it', '14:35', '14:20', '15:00', true],
    ['when it was over while the system was down', '15:30', '15:10', '15:00', false],
    ['when nobody had fifteen minutes to come', '15:20', '14:50', '15:00', false],
  ])('AC-KT04-05 releases %s', (_, now, since, end, expected) => {
    const facts = booking(YESTERDAY, '14:00', end);
    expect(isReleasable(facts, moment(now, since))).toBe(expected);
  });
});
