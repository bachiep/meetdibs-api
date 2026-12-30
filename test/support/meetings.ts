import type { Client } from 'pg';

interface Meeting {
  organizerId: string;
  roomId: string;
  /** Vietnam time, for example `2026-12-29 09:00`. */
  start: string;
  end: string;
  /** When the room was taken; a day before it starts unless said. */
  booked?: string;
  expected: number;
  title?: string;
  url?: string;
  status?: 'CONFIRMED' | 'CHECKED_IN' | 'CANCELLED';
  deviceIds?: string[];
  guests?: { id: string; response: 'PENDING' | 'ACCEPTED' | 'DECLINED' }[];
}

/** Writes a meeting with its bookings directly, for facts that no API can create yet. */
export async function addMeeting(db: Client, meeting: Meeting) {
  const { organizerId, roomId, expected, title = 'Họp', status = 'CONFIRMED' } = meeting;
  const { deviceIds = [], guests = [] } = meeting;
  const times = [`${meeting.start}+07`, `${meeting.end}+07`];
  const cancelled = status === 'CANCELLED';
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO meetings (organizer_id, title, expected_attendees, start_at, end_at, meeting_url,
                           status, cancel_reason_id, cancelled_by, cancelled_at)
     SELECT $1, $2, $3, $4, $5, $7, CASE WHEN $6 THEN 'CANCELLED' ELSE 'SCHEDULED' END,
            CASE WHEN $6 THEN (SELECT id FROM cancel_reasons WHERE code = 'OTHER') END,
            CASE WHEN $6 THEN $1::uuid END, CASE WHEN $6 THEN now() END
     RETURNING id`,
    [organizerId, title, expected, ...times, cancelled, meeting.url ?? null],
  );
  const id = rows[0]!.id;
  await db.query(
    `INSERT INTO room_bookings (meeting_id, room_id, start_at, end_at, status,
                                checked_in_at, checked_in_by, released_at, created_at)
     SELECT $1, $2, $3, $4, $5::text, CASE WHEN $5::text = 'CHECKED_IN' THEN now() END,
            CASE WHEN $5::text = 'CHECKED_IN' THEN $6::uuid END,
            CASE WHEN $5::text = 'CANCELLED' THEN now() END,
            coalesce($7::timestamptz, $3::timestamptz - interval '1 day')`,
    [id, roomId, ...times, status, organizerId, meeting.booked ? `${meeting.booked}+07` : null],
  );
  await db.query(
    `INSERT INTO equipment_bookings (meeting_id, equipment_id, start_at, end_at, status)
     SELECT $1, device, $2, $3, $4 FROM unnest($5::uuid[]) AS device`,
    [id, ...times, cancelled ? 'RELEASED' : 'RESERVED', deviceIds],
  );
  for (const guest of guests) {
    await db.query(
      `INSERT INTO meeting_participants (meeting_id, user_id, response, responded_at)
       VALUES ($1, $2, $3::text, CASE WHEN $3::text <> 'PENDING' THEN now() END)`,
      [id, guest.id, guest.response],
    );
  }
  return id;
}
