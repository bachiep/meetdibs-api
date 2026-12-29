import { z } from 'zod';

export const MeetingState = z.enum([
  'CANCELLED',
  'NO_SHOW',
  'ENDED',
  'IN_PROGRESS',
  'CHECKED_IN',
  'AWAITING_CHECK_IN',
  'UPCOMING',
]);
export type MeetingState = z.infer<typeof MeetingState>;

export interface MeetingFacts {
  status: 'SCHEDULED' | 'CANCELLED';
  bookingStatus: 'CONFIRMED' | 'CHECKED_IN' | 'CHECKED_OUT' | 'NO_SHOW' | 'CANCELLED';
  startAt: Date;
  endAt: Date;
}

/** The one state people see. The order matters: the first that applies wins. */
export function meetingState(meeting: MeetingFacts, now: Date): MeetingState {
  const { status, bookingStatus, startAt, endAt } = meeting;
  if (status === 'CANCELLED') return 'CANCELLED';
  if (bookingStatus === 'NO_SHOW') return 'NO_SHOW';
  if (bookingStatus === 'CHECKED_OUT' || now >= endAt) return 'ENDED';
  const started = now >= startAt;
  if (bookingStatus === 'CHECKED_IN') return started ? 'IN_PROGRESS' : 'CHECKED_IN';
  return started ? 'AWAITING_CHECK_IN' : 'UPCOMING';
}
