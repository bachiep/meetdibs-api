import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { calendarFile } from '../../src/booking/calendar-file.js';
import { MailJob } from '../../src/notification/mail-job.js';
import { MAIL_ENV, TestMailbox } from '../support/mail.js';
import { addM1, iso, startMeetingApp, type MeetingApp } from '../support/meeting-app.js';

/** Reads the event like a calendar program: joins folded lines, then undoes the escapes. */
function parse(content: string) {
  expect(content.endsWith('\r\n')).toBe(true);
  for (const line of content.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  expect(content.replaceAll('\r\n', '')).not.toMatch(/[\r\n]/);
  const fields = content
    .replaceAll('\r\n ', '')
    .trimEnd()
    .split('\r\n')
    .map((line) => {
      const [, name, parameters, value] =
        /^([A-Z-]+)((?:;[A-Z-]+=(?:"[^"]*"|[^":;]*))*):(.*)$/.exec(line)!;
      return [name!, { parameters: parameters!, value: value! }] as const;
    });
  const text = (value: string) =>
    value.replace(/\\(.)/g, (_, char: string) => (char === 'n' ? '\n' : char));
  return {
    names: fields.map(([name]) => name),
    of: (name: string) => text(new Map(fields).get(name)!.value),
    parametersOf: (name: string) => new Map(fields).get(name)!.parameters,
  };
}

const event = {
  method: 'REQUEST' as const,
  id: '01890000-0000-7000-8000-000000000001',
  sequence: 3,
  now: new Date('2026-12-28T07:03:00Z'),
  title: 'M1',
  room: 'Hoa Mai',
  startAt: new Date('2026-12-29T02:00:00Z'),
  endAt: new Date('2026-12-29T03:00:00Z'),
  organizer: 'Bình',
  guest: { fullName: 'Chi', email: 'chi@example.test', response: 'PENDING' as const },
  from: 'no-reply@example.test',
  url: 'https://rooms.example.test/c/a/meetings/b',
};

describe('KT-15 the calendar file', () => {
  it('TC-6-41 AC-KT15-01 says what, where and when, in UTC', () => {
    const file = parse(calendarFile(event).content);
    expect(file.names[0]).toBe('BEGIN');
    expect(file.of('METHOD')).toBe('REQUEST');
    expect(file.of('UID')).toBe(`${event.id}@rooms.example.test`);
    expect(file.of('SEQUENCE')).toBe('3');
    expect(file.of('DTSTAMP')).toBe('20261228T070300Z');
    expect([file.of('DTSTART'), file.of('DTEND')]).toEqual([
      '20261229T020000Z',
      '20261229T030000Z',
    ]);
    expect([file.of('SUMMARY'), file.of('LOCATION')]).toEqual(['M1', 'Hoa Mai']);
    expect(file.of('STATUS')).toBe('CONFIRMED');
    expect(file.of('ORGANIZER')).toBe('mailto:no-reply@example.test');
  });

  it('TC-6-41 AC-KT15-01 keeps commas, line breaks and long Vietnamese titles', () => {
    for (const title of [
      'Họp A, B; C\\D\nDòng hai',
      'Đánh giá kết quả thử nghiệm đặt phòng họp 🎉 '.repeat(4).trim(),
    ]) {
      expect(parse(calendarFile({ ...event, title }).content).of('SUMMARY')).toBe(title);
    }
  });

  it('lets nobody add a line of their own through a title or a name', () => {
    const attack = 'X\r\nATTENDEE:mailto:thief@example.test';
    const name = 'A"\r\nMETHOD:CANCEL;X="';
    const { content } = calendarFile({
      ...event,
      title: attack,
      room: attack,
      organizer: name,
      guest: { ...event.guest, fullName: name },
    });
    const plain = parse(calendarFile(event).content);
    expect(parse(content).names).toEqual(plain.names);
  });

  it('TC-6-42 AC-KT15-02 asks the calendar program for no answer', () => {
    const { parametersOf, of } = parse(calendarFile(event).content);
    expect(of('ATTENDEE')).toBe('mailto:chi@example.test');
    expect(parametersOf('ATTENDEE')).toContain('RSVP=FALSE');
    expect(parametersOf('ATTENDEE')).toContain('PARTSTAT=NEEDS-ACTION');
  });
});

describe('KT-15 the calendar file in emails', () => {
  const mailbox = new TestMailbox();
  let app: MeetingApp;
  let m1: string;

  beforeAll(async () => {
    app = await startMeetingApp(MAIL_ENV, mailbox);
  });
  afterAll(() => app.stop());
  beforeEach(async () => {
    app.setNow('2026-12-28 14:03');
    mailbox.mails.length = 0;
    ({ m1 } = await addM1(app));
    await app.owner.db.query('DELETE FROM meeting_participants');
  });

  const mailsAt = async (time: string) => {
    app.setNow(time);
    await app.app.get(MailJob).run();
    return mailbox.mails.splice(0).map(({ letter }) => ({
      text: letter.lines.join('\n'),
      method: letter.calendar?.method,
      file: letter.calendar && parse(letter.calendar.content),
    }));
  };
  const invite = () => {
    const { binh, chi } = app.people;
    return app.ok('post', `meetings/${m1}/participants`, binh, { inviteeIds: [chi.id] });
  };

  it('TC-6-41 AC-KT15-01 follows one event from the invitation to the end', async () => {
    const { binh } = app.people;
    const { version } = (await invite()) as { version: number };
    const [invited] = await mailsAt('2026-12-28 14:04');
    const change = { version, startAt: iso('13:00'), endAt: iso('14:00') };
    await app.ok('patch', `meetings/${m1}`, binh, change);
    const [moved] = await mailsAt('2026-12-28 14:06');
    const { items } = (await app.ok('get', 'cancel-reasons', binh)) as { items: { id: string }[] };
    await app.ok('post', `meetings/${m1}/cancel`, binh, { reasonId: items[0]!.id });
    const [cancelled] = await mailsAt('2026-12-28 14:07');

    const all = [invited!, moved!, cancelled!];
    expect(all.map(({ method }) => method)).toEqual(['REQUEST', 'REQUEST', 'CANCEL']);
    expect(all.map(({ file }) => file!.of('METHOD'))).toEqual(['REQUEST', 'REQUEST', 'CANCEL']);
    expect(new Set(all.map(({ file }) => file!.of('UID'))).size).toBe(1);
    const numbers = all.map(({ file }) => Number(file!.of('SEQUENCE')));
    expect(numbers[0]).toBeLessThan(numbers[1]!);
    expect(numbers[1]).toBeLessThan(numbers[2]!);
    expect(moved!.file!.of('DTSTART')).toBe('20261229T060000Z');
    expect(cancelled!.file!.of('STATUS')).toBe('CANCELLED');
  });

  it('AC-KT15-01 takes the event away from somebody who is no longer invited', async () => {
    const { binh, chi } = app.people;
    await invite();
    await mailsAt('2026-12-28 14:04');
    await app.ok('delete', `meetings/${m1}/participants/${chi.id}`, binh);
    expect(await mailsAt('2026-12-28 14:05')).toMatchObject([{ method: 'CANCEL' }]);
  });

  it('TC-6-42 AC-KT15-02 says that the answer counts on the web only', async () => {
    await invite();
    const [mail] = await mailsAt('2026-12-28 14:04');
    expect(mail!.text).toContain('Trả lời trong ứng dụng lịch không có tác dụng');
  });
});
