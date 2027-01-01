import type { CalendarFile } from '../notification/letter.js';
import type { Guest } from './guests.js';

interface CalendarEvent {
  method: CalendarFile['method'];
  id: string;
  /** Higher for each change, or calendar programs ignore it. */
  sequence: number;
  now: Date;
  title: string;
  room: string;
  startAt: Date;
  endAt: Date;
  organizer: string;
  guest: Pick<Guest, 'fullName' | 'response'> & { email: string };
  /** The address of MeetDibs, not of the organizer: answers sent there would be lost on them. */
  from: string;
  url: string;
}

const ANSWERS = { PENDING: 'NEEDS-ACTION', ACCEPTED: 'ACCEPTED', DECLINED: 'DECLINED' };

const utc = (time: Date) => time.toISOString().replace(/\.\d+|[-:]/g, '');
const text = (value: string) =>
  value
    .replace(/\r\n?/g, '\n')
    .replace(/[\\;,]/g, '\\$&')
    .replaceAll('\n', '\\n');
/** A parameter has no escape for these characters. */
const name = (value: string) => `"${value.replace(/["\p{Cc}]/gu, ' ')}"`;

/** At most 75 bytes a line, never cutting a character in two. */
function fold(line: string) {
  const parts = [''];
  let size = 0;
  for (const char of line) {
    const bytes = Buffer.byteLength(char);
    if (size + bytes > 75) {
      parts.push('');
      size = 1; // the space that marks the rest of a line
    }
    parts[parts.length - 1] += char;
    size += bytes;
  }
  return parts.join('\r\n ');
}

/** One event, as in RFC 5545 and RFC 5546, that programs add, update or remove by its `UID`. */
export function calendarFile(event: CalendarEvent): CalendarFile {
  const { method, guest, url } = event;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//MeetDibs//MeetDibs//VI',
    `METHOD:${method}`,
    'BEGIN:VEVENT',
    `UID:${event.id}@${new URL(url).hostname}`,
    `SEQUENCE:${event.sequence}`,
    `DTSTAMP:${utc(event.now)}`,
    `DTSTART:${utc(event.startAt)}`,
    `DTEND:${utc(event.endAt)}`,
    `SUMMARY:${text(event.title)}`,
    `LOCATION:${text(event.room)}`,
    `DESCRIPTION:${text(`Xem và trả lời trên MeetDibs: ${url}`)}`,
    `STATUS:${method === 'CANCEL' ? 'CANCELLED' : 'CONFIRMED'}`,
    `ORGANIZER;CN=${name(event.organizer)}:mailto:${event.from}`,
    `ATTENDEE;CN=${name(guest.fullName)};PARTSTAT=${ANSWERS[guest.response]};RSVP=FALSE:mailto:${guest.email}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  return { method, content: lines.map((line) => `${fold(line)}\r\n`).join('') };
}
