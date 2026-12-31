import type { Moment } from './moment.js';

export interface HeldRoom {
  startAt: Date;
  endAt: Date;
  /** When the room was taken for this hour, not when the meeting was first made. */
  bookedAt: Date;
}

const latest = (...times: number[]) => Math.max(...times);

/** BR-21: a quarter of an hour from the start, or from the booking when that came later. */
const usualDeadline = ({ startAt, endAt, bookedAt }: HeldRoom, { grace }: Moment) =>
  Math.min(endAt.getTime(), latest(startAt.getTime(), bookedAt.getTime()) + grace);

/** BR-27: and never before people had as long with the system running. */
const fairDeadline = (room: HeldRoom, moment: Moment) =>
  latest(usualDeadline(room, moment), moment.runningSince.getTime() + moment.grace);

/** From when until when someone can check in. At the deadline itself it is too late. */
export function checkInWindow(room: HeldRoom, moment: Moment) {
  return {
    opensAt: new Date(room.startAt.getTime() - moment.opensBefore),
    deadline: new Date(Math.min(room.endAt.getTime(), fairDeadline(room, moment))),
  };
}

/**
 * Whether a room nobody checked in to is given back now. Never when the meeting was over before
 * people had their time: that is an outage, not someone who did not come.
 */
export function isReleasable(room: HeldRoom, moment: Moment) {
  const deadline = fairDeadline(room, moment);
  return deadline <= room.endAt.getTime() && deadline <= moment.now.getTime();
}
