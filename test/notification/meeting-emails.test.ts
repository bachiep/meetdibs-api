import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MailJob } from '../../src/notification/mail-job.js';
import { MAIL_ENV, TestMailbox } from '../support/mail.js';
import { addM1, at, iso, startMeetingApp, type MeetingApp } from '../support/meeting-app.js';
import { addMeeting } from '../support/meetings.js';

describe('emails about meetings', () => {
  const mailbox = new TestMailbox();
  let app: MeetingApp;
  let m1: string;
  let data: Awaited<ReturnType<typeof addM1>>;

  beforeAll(async () => {
    app = await startMeetingApp(MAIL_ENV, mailbox);
  });
  afterAll(() => app.stop());
  beforeEach(async () => {
    app.setNow('2026-12-28 14:03');
    mailbox.isDown = false;
    mailbox.take();
    mailbox.tries = 0;
    data = await addM1(app);
    m1 = data.m1;
  });

  const runAt = async (time: string) => {
    app.setNow(time);
    await app.app.get(MailJob).run();
    return mailbox.take();
  };
  const moveTo = (start: string, end: string, version: number, person = app.people.binh) =>
    app.ok('patch', `meetings/${m1}`, person, { version, startAt: iso(start), endAt: iso(end) });
  const cancel = async (person = app.people.binh) => {
    const { items } = (await app.ok('get', 'cancel-reasons', person)) as {
      items: { id: string }[];
    };
    await app.ok('post', `meetings/${m1}/cancel`, person, { reasonId: items[0]!.id });
  };
  const rows = async () =>
    (
      await app.owner.db.query<{ status: string; attempts: number; last_error: string | null }>(
        'SELECT status, attempts, last_error FROM notifications ORDER BY id',
      )
    ).rows;

  it('AC-US04-06 waits for a mail service that needs longer than an idle transaction may last', async () => {
    await moveTo('10:00', '11:00', 1);
    mailbox.delay = 11_000;
    const mails = await runAt('2026-12-28 14:05').finally(() => (mailbox.delay = 0));
    expect(mails).toHaveLength(1);
    expect(await rows()).toContainEqual({ status: 'SENT', attempts: 0, last_error: null });
    expect(await runAt('2026-12-28 14:06')).toEqual([]);
  }, 20_000);

  it('TC-6-01 AC-US02-09 sends one email for three moves in a row', async () => {
    await moveTo('10:00', '11:00', 1);
    app.setNow('2026-12-28 14:03:20');
    await moveTo('11:00', '12:00', 2);
    app.setNow('2026-12-28 14:03:40');
    await moveTo('13:00', '14:00', 3);

    expect(await runAt('2026-12-28 14:04:30')).toEqual([]);
    const mails = await runAt('2026-12-28 14:05');
    expect(mails).toHaveLength(1); // Dũng declined, Bình did it
    expect(mails[0]).toMatchObject({ subject: 'Đổi giờ: M1' });
    expect(mails[0]!.text).toContain('Giờ: 13:00–14:00, Thứ 3 29/12/2026');
    expect(mails[0]!.text).toContain('Giờ cũ: 09:00–10:00, Thứ 3 29/12/2026');
    expect(mails[0]!.text).toContain(`/meetings/${m1}`);
    expect(mails[0]!.text).not.toMatch(/10:00–11:00|11:00–12:00/);
  });

  it('TC-6-02 AC-US02-09 tells the next move from the time in the last email', async () => {
    await moveTo('10:00', '11:00', 1);
    expect(await runAt('2026-12-28 14:05')).toHaveLength(1);
    await moveTo('11:00', '12:00', 2);
    const [mail, ...others] = await runAt('2026-12-28 14:07');
    expect(others).toEqual([]);
    expect(mail!.text).toContain('Giờ cũ: 10:00–11:00');
    expect(mail!.text).not.toContain('09:00');
  });

  it('TC-6-03 AC-US04-06 sends once the mail service is back', async () => {
    mailbox.isDown = true;
    await cancel();
    for (const time of ['14:03', '14:05', '14:13']) {
      expect(await runAt(`2026-12-28 ${time}`)).toEqual([]);
    }
    mailbox.isDown = false;
    expect(await runAt('2026-12-28 14:33')).toMatchObject([{ subject: 'Đã hủy: M1' }]);
    expect(await runAt('2026-12-28 15:33')).toEqual([]);
    expect(await rows()).toMatchObject([{ status: 'SENT', last_error: null }]);
  });

  it('TC-6-04 AC-US04-06 gives up after five tries and writes down no address', async ({
    signal,
  }) => {
    mailbox.isDown = true;
    await cancel();
    // Check both sides of each retry boundary without polling through two hours of idle time.
    const start = Date.parse(at('2026-12-28 14:03'));
    const check = async (elapsed: number, tries: number) => {
      signal.throwIfAborted();
      app.setTime(new Date(start + elapsed));
      await app.app.get(MailJob).run();
      expect(mailbox.tries).toBe(tries);
    };
    await check(0, 1);
    for (const [index, minute] of [2, 10, 30, 60].entries()) {
      await check(minute * 60_000 - 1, index + 1);
      await check(minute * 60_000, index + 2);
    }
    await check(120 * 60_000, 5);
    expect(await rows()).toEqual([
      { status: 'FAILED', attempts: 5, last_error: 'Error ECONNECTION 451' },
    ]);
    expect(app.logger.lines.join('\n')).not.toMatch(/@example\.test/);
  });

  it('TC-6-06 AC-US04-06 sends nothing for a change that was refused', async () => {
    await app.refused('patch', `meetings/${m1}`, app.people.binh, { version: 9, title: 'X' });
    expect(await runAt('2026-12-28 14:10')).toEqual([]);
    expect(await rows()).toEqual([]);
  });

  it('TC-6-07 AC-US02-09 tells only the end of the story', async () => {
    await moveTo('10:00', '11:00', 1);
    await cancel();
    expect(await runAt('2026-12-28 14:05')).toMatchObject([{ subject: 'Đã hủy: M1' }]);
    expect((await rows()).map(({ status }) => status).sort()).toEqual(['CANCELLED', 'SENT']);
  });

  it('tells the organizer what an administrator changed, and who did', async () => {
    await moveTo('10:00', '11:00', 1, app.people.an);
    const mails = await runAt('2026-12-28 14:05');
    expect(mails.map(({ subject }) => subject).sort()).toEqual([
      'Cuộc họp của bạn được sửa: M1',
      'Đổi giờ: M1',
    ]);
    const own = mails.find(({ subject }) => subject.startsWith('Cuộc họp của bạn'))!;
    expect(own.text).toContain('An đã sửa cuộc họp "M1" của bạn: giờ.');
  });

  it('keeps the online link out of every email', async () => {
    await app.owner.db.query(
      `UPDATE meetings SET meeting_url = 'https://meet.example.test/secret'`,
    );
    await moveTo('10:00', '11:00', 1);
    const [mail] = await runAt('2026-12-28 14:05');
    expect(JSON.stringify(mail)).not.toContain('secret');
  });

  it('sends nothing to somebody who was locked', async () => {
    await cancel();
    await app.owner.db.query(`UPDATE users SET status = 'LOCKED' WHERE id = $1`, [
      app.people.chi.id,
    ]);
    expect(await runAt('2026-12-28 14:05')).toEqual([]);
    await app.owner.db.query(`UPDATE users SET status = 'ACTIVE'`);
  });

  describe('maintenance', () => {
    const setRoom = (status: string, person = app.people.an) =>
      app.ok('put', `rooms/${data.rooms.hoaMai.id}/status`, person, { status });

    it('TC-6-08 AC-US11-08 tells the organizer once, about the meetings still to come', async () => {
      const place = { organizerId: app.people.binh.id, roomId: data.rooms.hoaMai.id, expected: 2 };
      await addMeeting(app.owner.db, {
        ...place,
        title: 'Đã bỏ',
        start: '2026-12-30 09:00',
        end: '2026-12-30 10:00',
        status: 'CANCELLED',
      });
      await setRoom('MAINTENANCE');
      const mails = await runAt('2026-12-28 14:05');
      expect(mails).toMatchObject([{ subject: 'Phòng Hoa Mai đang bảo trì' }]);
      expect(mails[0]!.text).toContain('M1: 09:00–10:00, Thứ 3 29/12/2026, Hoa Mai');
      expect(mails[0]!.text).not.toContain('Đã bỏ');

      const book = {
        roomId: data.rooms.hoaMai.id,
        title: 'Mới',
        startAt: iso('15:00'),
        endAt: iso('16:00'),
        expectedAttendees: 2,
      };
      const key = (last: number) => ({
        ...book,
        requestKey: `00000000-0000-4000-8000-00000000000${last}`,
      });
      expect(await app.refused('post', 'meetings', app.people.dung, key(1))).toMatchObject({
        code: 'ROOM_UNAVAILABLE',
      });
      await setRoom('ACTIVE');
      await app.ok('post', 'meetings', app.people.dung, key(2));
    });

    it('TC-6-09 AC-US11-08 sends nothing about own meetings, or when it is already over', async () => {
      await setRoom('MAINTENANCE');
      await setRoom('ACTIVE');
      expect(await runAt('2026-12-28 14:05')).toEqual([]);

      await app.owner.db.query('UPDATE meetings SET organizer_id = $1', [app.people.an.id]);
      await setRoom('MAINTENANCE');
      expect(await runAt('2026-12-28 14:10')).toEqual([]);
    });

    it('AC-US11-08 tells whoever booked a device, or a room that has it built in', async () => {
      const repair = (id: string) =>
        app.ok('put', `equipment/${id}/status`, app.people.an, { status: 'MAINTENANCE' });
      await repair(data.devices.w1);
      await repair(data.devices.w2); // nobody booked it
      await app.owner.db.query('UPDATE equipment SET fixed_room_id = $1 WHERE id = $2', [
        data.rooms.hoaMai.id,
        data.devices.p1,
      ]);
      await repair(data.devices.p1);
      const mails = await runAt('2026-12-28 14:05');
      expect(mails.map(({ subject }) => subject).sort()).toEqual([
        'Máy chiếu P1 đang bảo trì',
        'Webcam W1 đang bảo trì',
      ]);
    });
  });

  it('TC-6-05 AC-US04-06 two jobs at once send each email once', async () => {
    const { CompanyDatabases } = await import('../../src/platform/database/company-databases.js');
    const { Composers } = await import('../../src/notification/composers.js');
    const { sendNextNotice } = await import('../../src/notification/send-notices.js');
    const { COMPANY } = await import('../support/company.js');
    const db = app.app.get(CompanyDatabases).open(COMPANY);
    const now = new Date(at('2026-12-28 14:05'));
    for (let round = 0; round < 20; round++) {
      await app.owner.db.query('DELETE FROM notifications');
      await app.owner.db.query(
        `INSERT INTO notifications (user_id, meeting_id, type, dedupe_key, payload, scheduled_at)
         SELECT $1, $2, 'MEETING_CANCELLED', 'n' || n, '{"version": 1}', $3
         FROM generate_series(1, 10) AS n`,
        [app.people.chi.id, m1, now],
      );
      const work = async () => {
        while ((await sendNextNotice(db, app.app.get(Composers), mailbox, now)) !== 'NOTHING_LEFT');
      };
      await Promise.all([work(), work()]);
      const ids = mailbox.mails.splice(0).map(({ id }) => id);
      expect(ids).toHaveLength(10);
      expect(new Set(ids).size).toBe(10);
    }
  });
});

it('TC-6-10 AC-US04-06 without a mail service nothing waits for the day there is one', async () => {
  const mailbox = new TestMailbox();
  const app = await startMeetingApp({}, mailbox);
  try {
    const { m1 } = await addM1(app);
    await app.owner.db.query(
      `INSERT INTO notifications (user_id, meeting_id, type, dedupe_key, payload, scheduled_at)
       SELECT $1, $2, 'MEETING_CANCELLED', 'n' || n, '{"version": 1}', $3
       FROM generate_series(1, 3) AS n`,
      [app.people.chi.id, m1, at('2026-12-28 14:00')],
    );
    await app.app.get(MailJob).run();
    const { rows } = await app.owner.db.query(
      'SELECT DISTINCT status, last_error FROM notifications',
    );
    expect(rows).toEqual([{ status: 'CANCELLED', last_error: 'NO_MAIL_SERVICE' }]);
    expect(mailbox.tries).toBe(0);
  } finally {
    await app.stop();
  }
});
