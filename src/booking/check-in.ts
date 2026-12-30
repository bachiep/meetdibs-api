import { sql } from 'kysely';
import { z } from 'zod';
import type { CurrentUser } from '../identity/sessions.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { quarterOf, QUARTER } from './booking-time.js';
import { checkInWindow } from './check-in-window.js';
import { overlaps } from './free-devices.js';
import type { MeetingFacts } from './meeting-state.js';
import { Meeting, readMeeting } from './meetings.js';
import type { Moment } from './moment.js';
import { releaseDevices } from './reserve.js';

export const CheckIn = z.strictObject({
  /** From the QR code at the door. */
  code: z.string().min(1).max(200),
  /** Which one, when the person has two meetings to choose from. */
  meetingId: z.uuid().toLowerCase().optional(),
});
export type CheckIn = z.infer<typeof CheckIn>;

export const CheckInAnswer = z.strictObject({
  meeting: Meeting,
  /** Someone had already done it. */
  already: z.boolean(),
});
export type CheckInAnswer = z.infer<typeof CheckInAnswer>;

const DAY = 24 * 60 * 60_000;

const refuse = (reason: string, message: string, details: object = {}) =>
  new AppError('INVALID_STATE', message, { reason, ...details });

/**
 * Checks in to the meeting of this person that is open in this room. Every refusal says why, and
 * what the page needs to help the person on.
 */
export const checkIn = (
  db: Database,
  moment: Moment,
  user: CurrentUser,
  roomId: string,
  { code, meetingId }: CheckIn,
): Promise<CheckInAnswer> =>
  db.transaction().execute(async (trx) => {
    const { now } = moment;
    await requireCode(trx, roomId, code);
    const first = choose(await myMeetings(trx, moment, user), roomId, moment, meetingId);
    // Looked at again once it is locked: it may have been cancelled, moved or released meanwhile.
    await lockMeeting(trx, first.id);
    const mine = await myMeetings(trx, moment, user);
    if (!mine.some(({ id }) => id === first.id)) throw notInMeeting();
    const chosen = choose(mine, roomId, moment, first.id);
    if (chosen.isReleased) throw await released(trx, now, roomId, chosen);
    if (chosen.status === 'CONFIRMED') {
      await trx
        .updateTable('room_bookings')
        .set({ status: 'CHECKED_IN', checked_in_at: now, checked_in_by: user.id, updated_at: now })
        .where('meeting_id', '=', chosen.id)
        .execute();
    }
    return {
      meeting: await readMeeting(trx, moment, user, chosen.id),
      already: chosen.status === 'CHECKED_IN',
    };
  });

/** Gives the room back before the end. Asked again, it changes nothing. */
export const checkOut = (
  db: Database,
  moment: Moment,
  user: CurrentUser,
  id: string,
): Promise<Meeting> =>
  db.transaction().execute(async (trx) => {
    const { now } = moment;
    await lockMeeting(trx, id);
    const meeting = await readMeeting(trx, moment, user, id);
    const isGuest = meeting.myResponse !== null && meeting.myResponse !== 'DECLINED';
    if (meeting.organizer.id !== user.id && !isGuest) {
      throw new AppError('FORBIDDEN', 'Chỉ người trong cuộc họp mới trả phòng được.');
    }
    if (meeting.checkIn.checkedOutAt) return meeting;
    if (meeting.state !== 'CHECKED_IN' && meeting.state !== 'IN_PROGRESS') {
      throw new AppError('INVALID_STATE', 'Phòng này không ở trong tay bạn để trả.', {
        state: meeting.state,
      });
    }
    await trx
      .updateTable('room_bookings')
      .set({ status: 'CHECKED_OUT', checked_out_at: now, released_at: now, updated_at: now })
      .where('meeting_id', '=', id)
      .execute();
    await releaseDevices(trx, id);
    return readMeeting(trx, moment, user, id);
  });

const notInMeeting = () =>
  refuse('NOT_IN_MEETING', 'Bạn không có cuộc họp nào ở phòng này lúc này.');

const lockMeeting = (trx: Queryable, id: string) =>
  trx.selectFrom('meetings').select('id').where('id', '=', id).forNoKeyUpdate().execute();

async function requireCode(trx: Queryable, roomId: string, code: string) {
  const room = await trx
    .selectFrom('rooms')
    .select('check_in_code')
    .where('id', '=', roomId)
    .executeTakeFirst();
  if (!room) throw new AppError('NOT_FOUND', 'Không tìm thấy phòng.');
  if (room.check_in_code !== code) {
    throw refuse('WRONG_CODE', 'Mã này không còn dùng được. Báo quản trị viên giúp nhé.');
  }
}

/** The meetings this person can go to, from the ones going on to the ones a day away. */
async function myMeetings(trx: Queryable, moment: Moment, user: CurrentUser) {
  const { now } = moment;
  const rows = await trx
    .selectFrom('meetings as m')
    .innerJoin('room_bookings as b', 'b.meeting_id', 'm.id')
    .innerJoin('rooms as r', 'r.id', 'b.room_id')
    .leftJoin('meeting_participants as p', (join) =>
      join.onRef('p.meeting_id', '=', 'm.id').on('p.user_id', '=', user.id),
    )
    .select((eb) => [
      'm.id',
      'm.title',
      'b.room_id as roomId',
      'r.name as room',
      eb.ref('b.status').$castTo<MeetingFacts['bookingStatus']>().as('status'),
      'b.start_at as startAt',
      'b.end_at as endAt',
      'b.created_at as bookedAt',
      'b.released_at as releasedAt',
    ])
    .where((eb) =>
      eb.or([eb('m.organizer_id', '=', user.id), eb('p.response', 'in', ['PENDING', 'ACCEPTED'])]),
    )
    .where('b.status', 'in', ['CONFIRMED', 'CHECKED_IN', 'NO_SHOW'])
    .where(overlaps({ startAt: now, endAt: new Date(now.getTime() + DAY) }))
    .orderBy('b.start_at')
    .orderBy('m.id')
    .execute();
  return rows.map((row) => {
    const { opensAt, deadline } = checkInWindow(row, moment);
    const waits = row.status === 'CONFIRMED';
    return {
      ...row,
      opensAt,
      deadline,
      isReleased: row.status === 'NO_SHOW',
      isOpen: waits && opensAt <= now && now < deadline,
      isEarly: waits && now < opensAt,
      isLate: waits && now >= deadline,
    };
  });
}
type Mine = Awaited<ReturnType<typeof myMeetings>>[number];

/** The meeting to check in to, already checked in to, or lost. Otherwise says what is wrong. */
function choose(mine: Mine[], roomId: string, { now }: Moment, meetingId?: string): Mine {
  const asked = meetingId === undefined ? mine : mine.filter(({ id }) => id === meetingId);
  if (meetingId !== undefined && asked.length === 0) {
    throw new AppError('NOT_FOUND', 'Không tìm thấy cuộc họp.');
  }
  const here = asked.filter((meeting) => meeting.roomId === roomId);
  const open = here.filter(({ isOpen }) => isOpen);
  if (open.length > 1) {
    throw refuse('CHOOSE_MEETING', 'Bạn có hai cuộc họp sát giờ ở phòng này.', {
      meetings: open.map(({ id, title, startAt, endAt }) => ({ id, title, startAt, endAt })),
    });
  }
  const found =
    open[0] ??
    here.find(({ status }) => status === 'CHECKED_IN') ??
    here.find(({ isReleased }) => isReleased);
  if (found) return found;

  const late = here.find(({ isLate }) => isLate);
  if (late) {
    throw refuse('TOO_LATE', 'Đã quá hạn nhận phòng.', {
      meetingId: late.id,
      deadline: late.deadline,
    });
  }
  // The one going on first, then the nearest one to come.
  const next = asked.find(({ isOpen }) => isOpen) ?? asked.find(({ isEarly }) => isEarly);
  if (next && next.roomId !== roomId) {
    throw refuse('WRONG_ROOM', `Cuộc họp của bạn ở phòng ${next.room}.`, {
      meetingId: next.id,
      room: next.room,
      startAt: next.startAt,
    });
  }
  if (next && now < next.opensAt) {
    throw refuse('TOO_EARLY', 'Chưa tới giờ nhận phòng.', {
      meetingId: next.id,
      opensAt: next.opensAt,
    });
  }
  throw notInMeeting();
}

/** What someone whose room was given back can still do: take it again if it is free. */
async function released(trx: Queryable, now: Date, roomId: string, { id, releasedAt }: Mine) {
  const startAt = new Date(quarterOf(now));
  const quarter = { startAt, endAt: new Date(startAt.getTime() + QUARTER) };
  const { isFree } = await trx
    .selectFrom('rooms as r')
    .select((eb) =>
      eb
        .and([
          eb('r.status', '=', 'ACTIVE'),
          eb.not(
            eb.exists(
              eb
                .selectFrom('room_bookings as b')
                .select(sql`1`.as('one'))
                .whereRef('b.room_id', '=', 'r.id')
                .where('b.status', 'in', ['CONFIRMED', 'CHECKED_IN'])
                .where(overlaps(quarter)),
            ),
          ),
        ])
        .as('isFree'),
    )
    .where('r.id', '=', roomId)
    .executeTakeFirstOrThrow();
  return refuse('RELEASED', 'Phòng đã được trả lại vì không ai nhận đúng hạn.', {
    meetingId: id,
    releasedAt,
    isFree: Boolean(isFree),
  });
}
