import { Injectable, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { Composers, type Compose, type Notice } from '../notification/composers.js';
import type { CalendarFile, Letter } from '../notification/letter.js';
import { Config } from '../platform/config.js';
import type { Queryable } from '../platform/database/database.js';
import { hourOf, periodText } from '../notification/time-text.js';
import { calendarFile } from './calendar-file.js';
import type { Guest } from './guests.js';
import { meetingsCountingOn } from './maintenance.js';

const When = z.iso.datetime().transform((text) => new Date(text));
const Before = z.object({
  startAt: When.optional(),
  endAt: When.optional(),
  room: z.string().optional(),
});
const Payload = z.object({
  version: z.int(),
  from: Before.optional(),
  actorId: z.uuid().optional(),
  fields: z.array(z.string()).optional(),
  reason: z.string().optional(),
  note: z.string().nullish(),
  releasedAt: When.optional(),
});
type Payload = z.infer<typeof Payload>;

const FIELD_NAMES: Record<string, string> = {
  title: 'tên cuộc họp',
  description: 'mô tả',
  meetingUrl: 'link họp online',
  startAt: 'giờ',
  endAt: 'giờ',
  expectedAttendees: 'số người',
  roomId: 'phòng',
  equipment: 'thiết bị',
  participants: 'người được mời',
};
const MOST_LISTED = 10;
const ANSWER_ON_WEB = 'Trả lời trong ứng dụng lịch không có tác dụng với MeetDibs.';

async function findMeeting(db: Queryable, { meetingId }: Notice) {
  if (!meetingId) throw new Error('This notice needs a meeting');
  return db
    .selectFrom('meetings as m')
    .innerJoin('room_bookings as b', 'b.meeting_id', 'm.id')
    .innerJoin('rooms as r', 'r.id', 'b.room_id')
    .innerJoin('users as o', 'o.id', 'm.organizer_id')
    .select([
      'm.id',
      'm.title',
      'm.start_at as startAt',
      'm.end_at as endAt',
      'm.status',
      'm.version',
      'm.organizer_id as organizerId',
      'o.full_name as organizer',
      'r.name as room',
    ])
    .where('m.id', '=', meetingId)
    .executeTakeFirstOrThrow();
}
type Found = Awaited<ReturnType<typeof findMeeting>>;

const nameOf = async (db: Queryable, id: string | undefined) => {
  if (!id) return 'Quản trị viên';
  const person = await db
    .selectFrom('users')
    .select('full_name')
    .where('id', '=', id)
    .executeTakeFirstOrThrow();
  return person.full_name;
};

/** Still expected to come: somebody uninvited or who declined has no use for a new time. */
const isGuest = async (db: Queryable, { meetingId, userId }: Notice) =>
  (await db
    .selectFrom('meeting_participants')
    .select('user_id')
    .where('meeting_id', '=', meetingId)
    .where('user_id', '=', userId)
    .where('response', '<>', 'DECLINED')
    .executeTakeFirst()) !== undefined;

/**
 * What this person has not been told yet, from the oldest change on. Nothing when a newer notice of
 * the same kind waits: that one will tell it all.
 */
async function untold(db: Queryable, { type, meetingId, userId, payload }: Notice) {
  const { version } = Payload.parse(payload);
  const rows = await db
    .selectFrom('notifications')
    .select(['payload', 'status'])
    .where('type', '=', type)
    .where('meeting_id', '=', meetingId)
    .where('user_id', '=', userId)
    .execute();
  const all = rows
    .map((row) => ({ ...Payload.parse(row.payload), isSent: row.status === 'SENT' }))
    .sort((a, b) => a.version - b.version);
  if (all.some((other) => other.version > version)) return undefined;
  return all.slice(all.findLastIndex(({ isSent }) => isSent) + 1);
}

/** The time and room they knew, for what is different now. */
function before(changes: Payload[], meeting: Found) {
  const from = changes.map((change) => change.from ?? {});
  const time = from.find(({ startAt, endAt }) => startAt && endAt);
  const room = from.find((part) => part.room)?.room;
  const isMoved =
    time &&
    (time.startAt!.getTime() !== meeting.startAt.getTime() ||
      time.endAt!.getTime() !== meeting.endAt.getTime());
  return {
    asksAgain: time !== undefined,
    time: isMoved ? periodText(time.startAt!, time.endAt!) : undefined,
    room: room !== meeting.room ? room : undefined,
  };
}

const where = (meeting: Found) =>
  `Giờ: ${periodText(meeting.startAt, meeting.endAt)}\nPhòng: ${meeting.room}`;
const reasonText = ({ reason, note }: Payload) =>
  `Lý do: ${reason ?? 'không ghi'}${note ? `\nGhi chú: ${note}` : ''}`;

/** Writes the emails about meetings. Online links stay out: an old email would keep an old link. */
@Injectable()
export class BookingLetters implements OnModuleInit {
  constructor(
    private readonly composers: Composers,
    private readonly config: Config,
  ) {}

  onModuleInit() {
    const add = (type: string, compose: Compose) => this.composers.add(type, compose);
    add('MEETING_INVITED', this.invited);
    add('MEETING_UNINVITED', this.uninvited);
    add('GUEST_DECLINED', this.guestDeclined);
    add('MEETING_MOVED', this.moved);
    add('MEETING_CHANGED_BY_ADMIN', this.changedByAdmin);
    add('MEETING_CANCELLED', this.cancelled);
    add('MEETING_CANCELLED_BY_ADMIN', this.cancelled);
    add('ORGANIZER_ASSIGNED', this.organizerAssigned);
    add('ORGANIZER_REMOVED', this.organizerRemoved);
    add('ROOM_RELEASED', this.roomReleased);
    add('ROOM_IN_MAINTENANCE', this.roomInMaintenance);
    add('DEVICE_IN_MAINTENANCE', this.deviceInMaintenance);
  }

  private link(notice: Notice, label = 'Mở cuộc họp') {
    const page = notice.meetingId ? `meetings/${notice.meetingId}` : 'my-meetings';
    return { label, url: `${this.config.webOrigin}/c/${notice.companyId}/${page}` };
  }

  /** The meeting, as long as it is still going to take place. */
  private async coming(db: Queryable, notice: Notice, now: Date) {
    const meeting = await findMeeting(db, notice);
    return meeting.status === 'CANCELLED' || meeting.endAt <= now ? undefined : meeting;
  }

  /** For the calendar of this person. It shows their last answer, if they are still invited. */
  private async calendar(
    db: Queryable,
    notice: Notice,
    now: Date,
    method: CalendarFile['method'],
    meeting: Found,
  ): Promise<CalendarFile> {
    const guest = await db
      .selectFrom('users as u')
      .leftJoin('meeting_participants as p', (join) =>
        join.onRef('p.user_id', '=', 'u.id').on('p.meeting_id', '=', meeting.id),
      )
      .select((eb) => [
        'u.full_name as fullName',
        'u.email',
        eb.ref('p.response').$castTo<Guest['response'] | null>().as('response'),
      ])
      .where('u.id', '=', notice.userId)
      .executeTakeFirstOrThrow();
    return calendarFile({
      ...meeting,
      method,
      sequence: meeting.version,
      now,
      guest: { ...guest, response: guest.response ?? 'PENDING' },
      from: this.config.mail!.from, // letters are only written when there is a mail service
      url: this.link(notice).url,
    });
  }

  private readonly invited: Compose = async (db, notice, now) => {
    const meeting = await this.coming(db, notice, now);
    if (!meeting || !(await isGuest(db, notice))) return undefined;
    return {
      subject: `Mời họp: ${meeting.title}`,
      lines: [
        `${meeting.organizer} mời bạn dự cuộc họp "${meeting.title}".`,
        where(meeting),
        `Mở cuộc họp và bấm Đồng ý hoặc Từ chối để người tổ chức biết. ${ANSWER_ON_WEB}`,
      ],
      action: this.link(notice, 'Xem và trả lời'),
      calendar: await this.calendar(db, notice, now, 'REQUEST', meeting),
    };
  };

  private readonly uninvited: Compose = async (db, notice, now) => {
    const meeting = await this.coming(db, notice, now);
    if (!meeting || (await isGuest(db, notice))) return undefined;
    return {
      subject: `Bạn không còn trong cuộc họp: ${meeting.title}`,
      lines: [
        `Bạn không cần dự cuộc họp "${meeting.title}" do ${meeting.organizer} tổ chức nữa.`,
        where(meeting),
      ],
      calendar: await this.calendar(db, notice, now, 'CANCEL', meeting),
    };
  };

  private readonly guestDeclined: Compose = async (db, notice, now) => {
    const meeting = await this.coming(db, notice, now);
    if (meeting?.organizerId !== notice.userId) return undefined;
    const guest = await nameOf(db, Payload.parse(notice.payload).actorId);
    return {
      subject: `${guest} không dự được: ${meeting.title}`,
      lines: [
        `${guest} đã đồng ý dự cuộc họp "${meeting.title}", nay đổi thành từ chối.`,
        where(meeting),
      ],
      action: this.link(notice),
    };
  };

  private readonly moved: Compose = async (db, notice, now) => {
    const meeting = await this.coming(db, notice, now);
    const changes = meeting && (await untold(db, notice));
    if (!changes || !(await isGuest(db, notice))) return undefined;
    const old = before(changes, meeting);
    const what = [old.asksAgain && 'giờ', old.room && 'phòng'].filter(Boolean).join(' và ');
    const was = [old.time && `Giờ cũ: ${old.time}`, old.room && `Phòng cũ: ${old.room}`];
    return {
      subject: `Đổi ${what || 'phòng'}: ${meeting.title}`,
      lines: [
        `Cuộc họp "${meeting.title}" do ${meeting.organizer} tổ chức đã thay đổi.`,
        where(meeting),
        ...(old.time || old.room ? [was.filter(Boolean).join('\n')] : []),
        ...(old.asksAgain
          ? [`Giờ họp đã đổi, vui lòng trả lời lại trên trang cuộc họp. ${ANSWER_ON_WEB}`]
          : []),
      ],
      action: this.link(notice),
      calendar: await this.calendar(db, notice, now, 'REQUEST', meeting),
    };
  };

  private readonly changedByAdmin: Compose = async (db, notice, now) => {
    const meeting = await this.coming(db, notice, now);
    const changes = meeting && (await untold(db, notice));
    if (!changes || meeting.organizerId !== notice.userId) return undefined;
    const old = before(changes, meeting);
    const names = new Set(
      changes.flatMap(({ fields = [] }) => fields.map((field) => FIELD_NAMES[field] ?? field)),
    );
    const actor = await nameOf(db, changes.at(-1)?.actorId);
    const was = [old.time && `Giờ cũ: ${old.time}`, old.room && `Phòng cũ: ${old.room}`];
    return {
      subject: `Cuộc họp của bạn được sửa: ${meeting.title}`,
      lines: [
        `${actor} đã sửa cuộc họp "${meeting.title}" của bạn: ${[...names].join(', ')}.`,
        where(meeting),
        ...(old.time || old.room ? [was.filter(Boolean).join('\n')] : []),
      ],
      action: this.link(notice),
    };
  };

  private readonly cancelled: Compose = async (db, notice, now) => {
    const meeting = await findMeeting(db, notice);
    if (meeting.endAt <= now) return undefined;
    const payload = Payload.parse(notice.payload);
    const byAdmin = notice.type === 'MEETING_CANCELLED_BY_ADMIN';
    return {
      subject: `Đã hủy: ${meeting.title}`,
      lines: [
        byAdmin
          ? `${await nameOf(db, payload.actorId)} đã hủy cuộc họp "${meeting.title}" của bạn.`
          : `Cuộc họp "${meeting.title}" do ${meeting.organizer} tổ chức đã bị hủy.`,
        where(meeting),
        reasonText(payload),
      ],
      action: this.link(notice),
      // The organizer was never sent the event.
      ...(!byAdmin && { calendar: await this.calendar(db, notice, now, 'CANCEL', meeting) }),
    };
  };

  private readonly organizerAssigned: Compose = async (db, notice, now) => {
    const meeting = await this.coming(db, notice, now);
    if (meeting?.organizerId !== notice.userId) return undefined;
    const actor = await nameOf(db, Payload.parse(notice.payload).actorId);
    return {
      subject: `Bạn là người tổ chức: ${meeting.title}`,
      lines: [`${actor} đã giao cuộc họp "${meeting.title}" cho bạn tổ chức.`, where(meeting)],
      action: this.link(notice),
    };
  };

  private readonly organizerRemoved: Compose = async (db, notice, now) => {
    const meeting = await this.coming(db, notice, now);
    if (!meeting || meeting.organizerId === notice.userId) return undefined;
    return {
      subject: `Đổi người tổ chức: ${meeting.title}`,
      lines: [
        `Cuộc họp "${meeting.title}" của bạn nay do ${meeting.organizer} tổ chức.`,
        where(meeting),
      ],
    };
  };

  private readonly roomReleased: Compose = async (db, notice) => {
    const meeting = await findMeeting(db, notice);
    const { releasedAt } = Payload.parse(notice.payload);
    return {
      subject: `Phòng đã được trả lại: ${meeting.title}`,
      lines: [
        `Phòng của cuộc họp "${meeting.title}" đã được trả lại${releasedAt ? ` lúc ${hourOf(releasedAt)}` : ''} vì chưa có ai nhận phòng.`,
        where(meeting),
        'Nếu vẫn cần họp, hãy đặt một cuộc họp mới.',
      ],
      action: this.link(notice),
    };
  };

  private readonly roomInMaintenance: Compose = async (db, notice, now) => {
    const { resourceId } = z.object({ resourceId: z.uuid() }).parse(notice.payload);
    const room = await db
      .selectFrom('rooms')
      .select(['name', 'status'])
      .where('id', '=', resourceId)
      .executeTakeFirstOrThrow();
    if (room.status !== 'MAINTENANCE') return undefined;
    return this.maintenance(
      db,
      notice,
      now,
      { roomId: resourceId },
      {
        subject: `Phòng ${room.name} đang bảo trì`,
        opening: `Phòng ${room.name} vừa chuyển sang bảo trì. Bạn có cuộc họp đã đặt ở phòng này:`,
        advice: 'Cuộc họp chưa bị hủy. Hãy mở cuộc họp và đổi sang phòng khác nếu cần.',
      },
    );
  };

  private readonly deviceInMaintenance: Compose = async (db, notice, now) => {
    const { resourceId } = z.object({ resourceId: z.uuid() }).parse(notice.payload);
    const device = await db
      .selectFrom('equipment as e')
      .innerJoin('equipment_types as t', 't.id', 'e.equipment_type_id')
      .select(['t.name as type', 'e.asset_code as code', 'e.status'])
      .where('e.id', '=', resourceId)
      .executeTakeFirstOrThrow();
    if (device.status !== 'MAINTENANCE') return undefined;
    const name = `${device.type} ${device.code}`;
    return this.maintenance(
      db,
      notice,
      now,
      { deviceId: resourceId },
      {
        subject: `${name} đang bảo trì`,
        opening: `${name} vừa chuyển sang bảo trì. Bạn có cuộc họp đang cần thiết bị này:`,
        advice: 'Cuộc họp chưa bị hủy. Hãy mở cuộc họp để đổi thiết bị hoặc đổi phòng nếu cần.',
      },
    );
  };

  private async maintenance(
    db: Queryable,
    notice: Notice,
    now: Date,
    resource: Parameters<typeof meetingsCountingOn>[2],
    { subject, opening, advice }: { subject: string; opening: string; advice: string },
  ): Promise<Letter | undefined> {
    const meetings = await meetingsCountingOn(db, now, resource)
      .where('m.organizer_id', '=', notice.userId)
      .execute();
    if (meetings.length === 0) return undefined;
    const listed = meetings
      .slice(0, MOST_LISTED)
      .map(({ title, startAt, endAt, room }) => `${title}: ${periodText(startAt, endAt)}, ${room}`);
    const more = meetings.length - listed.length;
    return {
      subject,
      lines: [
        opening,
        [...listed, ...(more > 0 ? [`và ${more} cuộc khác`] : [])].join('\n'),
        advice,
      ],
      action: this.link(notice, 'Mở lịch của tôi'),
    };
  }
}
