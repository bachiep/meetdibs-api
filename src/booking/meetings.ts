import { z } from 'zod';
import type { CurrentUser } from '../identity/sessions.js';
import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { DAY, LONGEST, startOfDay } from './booking-time.js';
import { meetingState, MeetingState, type MeetingFacts } from './meeting-state.js';

export const Meeting = z.strictObject({
  id: z.uuid(),
  title: z.string(),
  description: z.string().nullable(),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  expectedAttendees: z.int(),
  state: MeetingState,
  room: z.strictObject({ id: z.uuid(), name: z.string(), location: z.string().nullable() }),
  organizer: z.strictObject({ id: z.uuid(), fullName: z.string() }),
  equipment: z.array(
    z.strictObject({
      typeId: z.uuid(),
      type: z.string(),
      assetCode: z.string(),
      name: z.string(),
    }),
  ),
  meetingUrl: z.string().nullable(),
  version: z.int(),
  /** Null for someone who was not invited, such as the organizer. */
  myResponse: z.enum(['PENDING', 'ACCEPTED', 'DECLINED']).nullable(),
});
export type Meeting = z.infer<typeof Meeting>;

/** What a calendar shows of a meeting. */
const MeetingSummary = Meeting.pick({
  id: true,
  title: true,
  startAt: true,
  endAt: true,
  state: true,
  room: true,
  organizer: true,
  myResponse: true,
});
type MeetingSummary = z.infer<typeof MeetingSummary>;
export const MeetingList = z.strictObject({ items: z.array(MeetingSummary) });
export type MeetingList = z.infer<typeof MeetingList>;

const LONGEST_LIST = 31;

// A date that does not exist stops there: no length can be told from it.
const RealDate = z.iso.date({ abort: true });

/** Vietnamese days, both included. */
export const MeetingsQuery = z.strictObject({ from: RealDate, to: RealDate }).refine(
  ({ from, to }) => {
    const days = (startOfDay(to).getTime() - startOfDay(from).getTime()) / DAY + 1;
    return days >= 1 && days <= LONGEST_LIST;
  },
  { path: ['to'] },
);
export type MeetingsQuery = z.infer<typeof MeetingsQuery>;

const selectMeetings = (db: Queryable, viewer: CurrentUser) =>
  db
    .selectFrom('meetings as m')
    .innerJoin('room_bookings as b', 'b.meeting_id', 'm.id')
    .innerJoin('rooms as r', 'r.id', 'b.room_id')
    .innerJoin('users as u', 'u.id', 'm.organizer_id')
    .leftJoin('meeting_participants as p', (join) =>
      join.onRef('p.meeting_id', '=', 'm.id').on('p.user_id', '=', viewer.id),
    )
    .select((eb) => [
      'm.id',
      'm.title',
      'm.start_at',
      'm.end_at',
      eb.ref('m.status').$castTo<MeetingFacts['status']>().as('status'),
      eb.ref('b.status').$castTo<MeetingFacts['bookingStatus']>().as('booking_status'),
      'r.id as room_id',
      'r.name as room_name',
      'r.location as room_location',
      'u.id as organizer_id',
      'u.full_name as organizer_name',
      eb.ref('p.response').$castTo<Meeting['myResponse']>().as('my_response'),
    ]);

type Row = Awaited<ReturnType<ReturnType<typeof selectMeetings>['executeTakeFirstOrThrow']>>;

function toSummary(row: Row, now: Date): MeetingSummary {
  const { start_at: startAt, end_at: endAt } = row;
  return {
    id: row.id,
    title: row.title,
    startAt: startAt.toISOString(),
    endAt: endAt.toISOString(),
    state: meetingState(
      { status: row.status, bookingStatus: row.booking_status, startAt, endAt },
      now,
    ),
    room: { id: row.room_id, name: row.room_name, location: row.room_location },
    organizer: { id: row.organizer_id, fullName: row.organizer_name },
    myResponse: row.my_response,
  };
}

/** For the people in the meeting and administrators; anyone else is told it does not exist. */
export async function readMeeting(
  db: Queryable,
  now: Date,
  viewer: CurrentUser,
  id: string,
): Promise<Meeting> {
  const meeting = await selectMeetings(db, viewer)
    .select(['m.description', 'm.expected_attendees', 'm.meeting_url', 'm.version'])
    .where('m.id', '=', id)
    .$if(!viewer.roles.includes('ADMIN'), (query) =>
      query.where((eb) =>
        eb.or([eb('m.organizer_id', '=', viewer.id), eb('p.user_id', 'is not', null)]),
      ),
    )
    .executeTakeFirst();
  if (!meeting) throw new AppError('NOT_FOUND', 'Không tìm thấy cuộc họp.');
  const equipment = await db
    .selectFrom('equipment_bookings as b')
    .innerJoin('equipment as e', 'e.id', 'b.equipment_id')
    .innerJoin('equipment_types as t', 't.id', 'e.equipment_type_id')
    .select(['t.id as typeId', 't.name as type', 'e.asset_code as assetCode', 'e.name'])
    .where('b.meeting_id', '=', id)
    .where('b.status', '=', 'RESERVED')
    .orderBy('t.name')
    .orderBy('e.asset_code')
    .execute();
  return {
    ...toSummary(meeting, now),
    description: meeting.description,
    expectedAttendees: meeting.expected_attendees,
    equipment,
    meetingUrl: meeting.meeting_url,
    version: meeting.version,
  };
}

/** The meetings someone holds or is invited to, administrators included. */
export async function listMeetings(
  db: Queryable,
  now: Date,
  viewer: CurrentUser,
  { from, to }: MeetingsQuery,
): Promise<MeetingList> {
  const start = startOfDay(from);
  const end = new Date(startOfDay(to).getTime() + DAY);
  // `meetings_duration_check` limits the length, so older meetings need not be read.
  const earliest = new Date(start.getTime() - LONGEST);
  // Two lists instead of one OR, so that each is found through its own index.
  const held = db.selectFrom('meetings').select('id').where('organizer_id', '=', viewer.id);
  const invited = db
    .selectFrom('meeting_participants')
    .select('meeting_id as id')
    .where('user_id', '=', viewer.id);
  const rows = await selectMeetings(db, viewer)
    .where(
      'm.id',
      'in',
      held.where('start_at', '<', end).where('start_at', '>', earliest).union(invited),
    )
    .where('m.start_at', '<', end)
    .where('m.start_at', '>', earliest)
    .where('m.end_at', '>', start)
    .orderBy('m.start_at')
    .orderBy('m.id')
    .execute();
  return { items: rows.map((row) => toSummary(row, now)) };
}
