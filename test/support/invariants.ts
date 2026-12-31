import type { Client } from 'pg';
import { expect } from 'vitest';

/** What must be true of the data at any moment, whatever was done. Each query finds the breaches. */
const BREACHES = {
  'a meeting is cancelled exactly when its room is given back as cancelled': `
    SELECT m.id FROM meetings m JOIN room_bookings b ON b.meeting_id = m.id
    WHERE (m.status = 'CANCELLED') <> (b.status = 'CANCELLED')`,
  'every meeting has a room': `
    SELECT m.id FROM meetings m
    WHERE NOT EXISTS (SELECT 1 FROM room_bookings b WHERE b.meeting_id = m.id)`,
  'devices are held only with a room': `
    SELECT d.meeting_id AS id FROM equipment_bookings d
    JOIN room_bookings b ON b.meeting_id = d.meeting_id
    WHERE d.status = 'RESERVED' AND b.status NOT IN ('CONFIRMED', 'CHECKED_IN')`,
  'a room is given back exactly when the meeting left it': `
    SELECT meeting_id AS id FROM room_bookings
    WHERE (released_at IS NULL) <> (status IN ('CONFIRMED', 'CHECKED_IN'))`,
  'someone checked in exactly when the status says so': `
    SELECT meeting_id AS id FROM room_bookings
    WHERE (checked_in_at IS NOT NULL) <> (status IN ('CHECKED_IN', 'CHECKED_OUT'))
       OR (checked_in_at IS NULL) <> (checked_in_by IS NULL)
       OR (checked_out_at IS NOT NULL) <> (status = 'CHECKED_OUT')`,
  'nobody is told that a room was given back when it was not': `
    SELECT b.meeting_id AS id FROM notifications n
    JOIN room_bookings b ON b.meeting_id = n.meeting_id
    WHERE n.type = 'ROOM_RELEASED' AND b.status <> 'NO_SHOW'`,
  'the organizer is not a guest too': `
    SELECT m.id FROM meetings m
    JOIN meeting_participants p ON p.meeting_id = m.id AND p.user_id = m.organizer_id`,
};

export async function expectInvariants(db: Client) {
  const broken: Record<string, string[]> = {};
  for (const [rule, query] of Object.entries(BREACHES)) {
    const { rows } = await db.query<{ id: string }>(query);
    if (rows.length > 0) broken[rule] = rows.map(({ id }) => id);
  }
  expect(broken).toEqual({});
}
