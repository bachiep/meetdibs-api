import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { insertSession } from '../../src/identity/sessions.js';
import { MailJob } from '../../src/notification/mail-job.js';
import { PlatformDatabase } from '../../src/platform/database/platform-database.js';
import { api, startApp, WEB } from '../support/app.js';
import { COMPANY } from '../support/company.js';
import { MAIL_ENV, TestMailbox } from '../support/mail.js';
import { addMeeting } from '../support/meetings.js';
import { connectOwner, type Role } from '../support/people.js';
import { addSharedRooms } from '../support/rooms.js';

const MINUTE = 60_000;
const START = new Date('2026-12-28T14:03:00+07:00');
type Person = { id: string; email: string; cookie: string };
interface Guest {
  id: string;
  fullName: string;
  response: string;
  isBusy: boolean | null;
}
interface Body {
  id: string;
  version: number;
  participants: Guest[];
  myResponse: string | null;
}

describe('US-04 inviting people to a meeting', () => {
  const mailbox = new TestMailbox();
  let now = START;
  let running: Awaited<ReturnType<typeof startApp>>;
  let owner: Awaited<ReturnType<typeof connectOwner>>;
  let rooms: Awaited<ReturnType<typeof addSharedRooms>>;
  let an: Person;
  let binh: Person;
  let chi: Person;
  let dung: Person;
  let m1: string;

  const addPerson = async (fullName: string, roles: Role[]): Promise<Person> => {
    const { id, email, accountId } = await owner.addUser({ fullName, roles, password: false });
    const token = await insertSession(running.app.get(PlatformDatabase), accountId, START);
    return { id, email, cookie: `session=${token}` };
  };
  const call = (
    method: 'get' | 'post' | 'put' | 'delete' | 'patch',
    path: string,
    person: Person,
    body?: object,
  ) =>
    api(running.server)
      [method](`/api/v1/${path}`)
      .set({ Origin: WEB, Cookie: person.cookie })
      .send(body);
  const invite = (people: { id: string }[], by = binh, meeting = m1) =>
    call('post', `meetings/${meeting}/participants`, by, {
      inviteeIds: people.map(({ id }) => id),
    });
  const uninvite = (person: Person, by = binh, meeting = m1) =>
    call('delete', `meetings/${meeting}/participants/${person.id}`, by);
  const respond = (person: Person, response: string, meeting = m1) =>
    call('put', `meetings/${meeting}/response`, person, { response });
  const guests = async (by = binh, meeting = m1) =>
    ((await call('get', `meetings/${meeting}`, by).expect(200)).body as Body).participants;
  const answers = async () =>
    Object.fromEntries((await guests()).map(({ fullName, response }) => [fullName, response]));
  const deliver = async () => {
    await running.app.get(MailJob).run();
    return mailbox.take();
  };
  const addSmallMeeting = (people: Person[]) =>
    addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaDao.id, // four seats
      start: '2026-12-29 14:00',
      end: '2026-12-29 15:00',
      expected: 1,
      guests: people.map(({ id }) => ({ id, response: 'PENDING' })),
    });

  beforeAll(async () => {
    running = await startApp({ env: MAIL_ENV, clock: { now: () => now }, mailer: mailbox });
    owner = await connectOwner(running.database.url('meetdibs_owner'));
    an = await addPerson('An', ['ADMIN']);
    binh = await addPerson('Bình', ['ORGANIZER']);
    chi = await addPerson('Chi', ['PARTICIPANT']);
    dung = await addPerson('Dũng', ['ORGANIZER']);
  });
  afterAll(async () => {
    await owner.db.end();
    await running.stop();
  });
  beforeEach(async () => {
    now = START;
    await owner.db.query('TRUNCATE rooms, equipment, meetings, audit_logs CASCADE');
    rooms = await addSharedRooms(owner.db);
    m1 = await addMeeting(owner.db, {
      title: 'Họp tuần',
      organizerId: binh.id,
      roomId: rooms.hoaMai.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 6,
      url: 'https://meet.example.test/secret',
    });
    mailbox.take();
  });

  it('TC-6-26 AC-US04-01 sends an invitation with everything but the online link', async () => {
    const response = await invite([an, chi]).expect(200);
    expect((response.body as Body).participants).toEqual([
      { id: an.id, fullName: 'An', response: 'PENDING', isBusy: false },
      { id: chi.id, fullName: 'Chi', response: 'PENDING', isBusy: false },
    ]);
    const mails = await deliver();
    expect(mails.map(({ to }) => to).sort()).toEqual([an.email, chi.email].sort());
    const { text, subject } = mails.find(({ to }) => to === an.email)!;
    expect(subject).toContain('Họp tuần');
    for (const part of [
      '09:00–10:00, Thứ 3 29/12/2026',
      'Hoa Mai',
      'Bình',
      `${WEB}/c/${COMPANY}/meetings/${m1}`,
    ]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('meet.example.test');
    // Asking again changes nothing and sends nothing.
    await invite([an]).expect(200);
    expect(await deliver()).toEqual([]);
  });

  it('E3 sends one current invitation after removal and re-invitation before delivery', async () => {
    await invite([an]).expect(200);
    await uninvite(an).expect(200);
    await invite([an]).expect(200);
    expect(await answers()).toEqual({ An: 'PENDING' });
    now = new Date(START.getTime() + MINUTE);
    expect(await deliver()).toMatchObject([{ to: an.email, subject: 'Mời họp: Họp tuần' }]);
  });

  it('E3 folds a move into an invitation still waiting for delivery', async () => {
    await invite([an]).expect(200);
    await call('patch', `meetings/${m1}`, binh, {
      version: 2,
      startAt: '2026-12-29T10:00:00+07:00',
      endAt: '2026-12-29T11:00:00+07:00',
    }).expect(200);
    expect(await deliver()).toEqual([]);
    now = new Date(START.getTime() + MINUTE);
    const messages = await deliver();
    expect(messages).toMatchObject([{ to: an.email, subject: 'Mời họp: Họp tuần' }]);
    expect(messages[0]!.text).toContain('10:00–11:00');
  });

  it('TC-6-27 AC-US04-02 shows the answer, and tells the organizer who no longer comes', async () => {
    await invite([an]).expect(200);
    await deliver();
    expect((await respond(an, 'ACCEPTED').expect(200)).body).toMatchObject({
      myResponse: 'ACCEPTED',
    });
    expect(await answers()).toEqual({ An: 'ACCEPTED' });
    now = new Date(START.getTime() + 2 * MINUTE);
    expect(await deliver()).toEqual([]);

    await respond(an, 'DECLINED').expect(200);
    expect(await answers()).toEqual({ An: 'DECLINED' });
    now = new Date(START.getTime() + 4 * MINUTE);
    const mails = await deliver();
    expect(mails.map(({ to }) => to)).toEqual([binh.email]);
    expect(mails[0]!.text).toContain('An');
  });

  it('tells the organizer once when somebody cannot decide, and not at all in the end', async () => {
    await invite([an]).expect(200);
    await deliver();
    const wait = (seconds: number) => (now = new Date(now.getTime() + seconds * 1000));
    for (const answer of ['ACCEPTED', 'DECLINED', 'ACCEPTED', 'DECLINED']) {
      wait(1);
      await respond(an, answer).expect(200);
    }
    wait(120);
    expect(await deliver()).toHaveLength(1);
    for (const answer of ['ACCEPTED', 'DECLINED', 'ACCEPTED']) {
      wait(1);
      await respond(an, answer).expect(200);
    }
    wait(120);
    expect(await deliver()).toEqual([]);
  });

  it('TC-6-29 AC-US04-03 refuses more people than there are seats', async () => {
    const small = await addSmallMeeting([an, chi]);
    await invite([dung], binh, small).expect(200);
    await deliver();
    const ha = await addPerson('Hà', ['PARTICIPANT']);
    const response = await invite([ha], binh, small);
    expect(response.body).toMatchObject({ code: 'CAPACITY_EXCEEDED', details: { capacity: 4 } });
    expect(await guests(binh, small)).toHaveLength(3);
    expect(await deliver()).toEqual([]);
  });

  it('TC-6-30 AC-US04-03 gives the last seat to one of two invitations at once', async () => {
    for (let round = 0; round < 20; round++) {
      await owner.db.query('TRUNCATE meetings CASCADE');
      const small = await addSmallMeeting([an, chi]);
      const ha = { id: (await owner.addUser({ password: false })).id };
      const both = await Promise.all([invite([dung], binh, small), invite([ha], an, small)]);
      expect(both.map(({ status }) => status).sort()).toEqual([200, 409]);
      expect(await guests(binh, small)).toHaveLength(3);
    }
  });

  it('TC-6-31 AC-US04-04 warns that somebody is busy, without saying with what', async () => {
    const busy = {
      roomId: rooms.hoaCuc.id,
      title: 'Họp kín',
      start: '2026-12-29 22:00',
      end: '2026-12-30 01:00',
      expected: 2,
    };
    await addMeeting(owner.db, { ...busy, organizerId: dung.id });
    const late = await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaLan.id,
      start: '2026-12-29 23:00',
      end: '2026-12-30 00:00',
      expected: 2,
    });
    const response = await invite([dung, chi], binh, late).expect(200);
    const isBusy = (people: Guest[]) => people.map((guest) => [guest.fullName, guest.isBusy]);
    expect(isBusy((response.body as Body).participants)).toEqual([
      ['Chi', false],
      ['Dũng', true],
    ]);
    expect(response.text).not.toContain('Họp kín');
    // Only whoever plans the meeting needs to know.
    expect(isBusy(await guests(chi, late))).toEqual([
      ['Chi', null],
      ['Dũng', null],
    ]);
  });

  it('TC-6-31 AC-US04-04 is not busy next to a meeting, or in one cancelled or declined', async () => {
    const other = { organizerId: dung.id, expected: 2, roomId: rooms.hoaCuc.id };
    const guest = [{ id: chi.id, response: 'DECLINED' as const }];
    await addMeeting(owner.db, { ...other, start: '2026-12-29 08:00', end: '2026-12-29 09:00' });
    await addMeeting(owner.db, {
      ...other,
      roomId: rooms.hoaSen.id,
      start: '2026-12-29 10:00',
      end: '2026-12-29 11:00',
    });
    await addMeeting(owner.db, {
      ...other,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      status: 'CANCELLED',
    });
    await addMeeting(owner.db, {
      ...other,
      organizerId: an.id,
      start: '2026-12-29 09:30',
      end: '2026-12-29 10:30',
      guests: guest,
    });
    await invite([chi, dung]).expect(200);
    expect((await guests()).map(({ isBusy }) => isBusy)).toEqual([false, false]);
  });

  it('TC-6-32 AC-US04-05 cannot come back when the seats are taken', async () => {
    const small = await addSmallMeeting([an, chi, dung]);
    await respond(dung, 'DECLINED', small).expect(200);
    const ha = await addPerson('Hà', ['PARTICIPANT']);
    await invite([ha], binh, small).expect(200);
    expect((await respond(dung, 'ACCEPTED', small)).body).toMatchObject({
      code: 'CAPACITY_EXCEEDED',
    });
    const mine = (await call('get', `meetings/${small}`, dung)).body as Body;
    expect(mine.myResponse).toBe('DECLINED');
    await respond(an, 'DECLINED', small).expect(200);
    await respond(dung, 'ACCEPTED', small).expect(200);
  });

  it('TC-6-33 AC-US04-07 answers only for oneself', async () => {
    await invite([chi]).expect(200);
    for (const person of [dung, binh, an]) {
      expect((await respond(person, 'ACCEPTED')).body).toMatchObject({ code: 'NOT_FOUND' });
    }
    await call('put', `meetings/${m1}/response`, chi, {
      response: 'ACCEPTED',
      userId: dung.id,
    }).expect(400);
    await respond(chi, 'PENDING').expect(400);
    expect(await answers()).toEqual({ Chi: 'PENDING' });
  });

  it('TC-6-34 AC-US04-09 tells who is no longer invited, and asks again afterwards', async () => {
    await invite([chi]).expect(200);
    await respond(chi, 'ACCEPTED').expect(200);
    await deliver();
    await uninvite(chi).expect(200);
    const [mail, ...rest] = await deliver();
    expect([mail?.to, rest]).toEqual([chi.email, []]);
    await call('get', `meetings/${m1}`, chi).expect(404);
    await uninvite(chi).expect(404);
    await invite([chi]).expect(200);
    expect(await answers()).toEqual({ Chi: 'PENDING' });
    expect((await deliver()).map(({ to }) => to)).toEqual([chi.email]);
  });

  it('AC-US04-09 inviting somebody who declined asks them again', async () => {
    await invite([chi]).expect(200);
    await respond(chi, 'DECLINED').expect(200);
    await deliver();
    await invite([chi]).expect(200);
    expect(await answers()).toEqual({ Chi: 'PENDING' });
    expect(await deliver()).toHaveLength(1);
  });

  it('TC-6-35 AC-US04-09 refuses the organizer, a locked person and a stranger', async () => {
    const locked = await owner.addUser({ status: 'LOCKED', password: false });
    const cases = [
      [binh, 'ORGANIZER'],
      [locked, 'NOT_ACTIVE'],
      [{ id: randomUUID() }, 'unknown'],
    ] as const;
    for (const [person, reason] of cases) {
      const response = await invite([chi, person]);
      expect(response.body).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { fields: [{ path: 'inviteeIds.1', reason }] },
      });
    }
    await invite([chi, chi]).expect(400);
    await invite([]).expect(400);
    expect(await guests()).toEqual([]);
    expect(await deliver()).toEqual([]);
  });

  it('TC-6-36 AC-US04-10 works until the meeting is over', async () => {
    await invite([chi]).expect(200);
    await owner.db.query(
      `UPDATE room_bookings SET status = 'CHECKED_IN', checked_in_at = start_at, checked_in_by = $1`,
      [binh.id],
    );
    now = new Date('2026-12-29T09:59:00+07:00');
    await invite([an]).expect(200);
    await respond(chi, 'ACCEPTED').expect(200);
    now = new Date('2026-12-29T10:00:00+07:00');
    const late = [await invite([dung]), await respond(chi, 'DECLINED'), await uninvite(chi)];
    for (const { body } of late) expect(body).toMatchObject({ code: 'INVALID_STATE' });

    now = START;
    const m3 = await addMeeting(owner.db, {
      organizerId: binh.id,
      roomId: rooms.hoaSen.id,
      start: '2026-12-29 09:00',
      end: '2026-12-29 10:00',
      expected: 2,
      status: 'CANCELLED',
      guests: [{ id: chi.id, response: 'PENDING' }],
    });
    for (const { body } of [await invite([an], binh, m3), await respond(chi, 'ACCEPTED', m3)]) {
      expect(body).toMatchObject({ code: 'INVALID_STATE' });
    }
  });

  it('TC-6-39 AC-US04-09 is for the organizer and administrators only', async () => {
    await invite([chi]).expect(200);
    const before = await guests();
    expect((await invite([an], dung)).status).toBe(404); // does not see the meeting
    await invite([dung]).expect(200);
    expect((await invite([an], dung)).status).toBe(403);
    expect((await uninvite(chi, dung)).status).toBe(403);
    expect((await invite([an], chi)).status).toBe(403);
    await uninvite(dung).expect(200);
    expect(await guests()).toEqual(before);
  });

  it('tells the organizer and writes down when an administrator invites people', async () => {
    await invite([chi], an).expect(200);
    now = new Date(START.getTime() + 2 * MINUTE);
    const mails = await deliver();
    expect(mails.map(({ to }) => to).sort()).toEqual([binh.email, chi.email].sort());
    const { rows } = await owner.db.query('SELECT actor_id, action, details FROM audit_logs');
    expect(rows).toEqual([
      { actor_id: an.id, action: 'MEETING_CHANGED', details: { fields: ['participants'] } },
    ]);
  });

  describe('while booking', () => {
    const book = (people: { id: string }[], more: object = {}) =>
      call('post', 'meetings', binh, {
        requestKey: randomUUID(),
        roomId: rooms.hoaDao.id,
        title: 'Họp nhóm',
        startAt: '2026-12-29T14:00:00+07:00',
        endAt: '2026-12-29T15:00:00+07:00',
        expectedAttendees: 2,
        inviteeIds: people.map(({ id }) => id),
        ...more,
      });
    const meetings = async () =>
      (await owner.db.query(`SELECT id FROM meetings WHERE title = 'Họp nhóm'`)).rowCount;

    it('AC-US04-01 invites in the same step, once also when it is sent again', async () => {
      const requestKey = randomUUID();
      const first = await book([an, chi], { requestKey });
      expect(first.status).toBe(201);
      expect((first.body as Body).participants.map(({ fullName }) => fullName)).toEqual([
        'An',
        'Chi',
      ]);
      await book([an, chi], { requestKey }).expect(201);
      expect(await deliver()).toHaveLength(2);
    });

    it('AC-US04-03 books nothing when not everybody fits or can be invited', async () => {
      const ha = await addPerson('Hà', ['PARTICIPANT']);
      expect((await book([an, chi, dung, ha])).body).toMatchObject({ code: 'CAPACITY_EXCEEDED' });
      expect((await book([binh])).body).toMatchObject({
        details: { fields: [{ path: 'inviteeIds.0', reason: 'ORGANIZER' }] },
      });
      expect(await meetings()).toBe(0);
      expect(await deliver()).toEqual([]);
    });
  });

  describe('looking for people', () => {
    const search = async (q: string, by = binh) =>
      (
        (await call('get', `users/search?${new URLSearchParams({ q }).toString()}`, by).expect(200))
          .body as { items: { id: string; fullName: string }[] }
      ).items;

    it('TC-6-37 AC-US04-11 needs two letters and gives ten people at most', async () => {
      for (const q of ['d', ' d ', '']) {
        await call('get', `users/search?q=${encodeURIComponent(q)}`, binh).expect(400);
      }
      expect(await search('dũ')).toEqual([
        { id: dung.id, fullName: 'Dũng', email: dung.email, department: null },
      ]);
      expect(await search('du')).toMatchObject([{ id: dung.id }]);
      expect(await search(dung.email.slice(0, 20).toUpperCase())).toMatchObject([{ id: dung.id }]);
      for (let i = 0; i < 12; i++) await owner.addUser({ fullName: 'Khánh', password: false });
      const found = await search('khánh');
      expect(found).toHaveLength(10);
      expect(await search('khánh')).toEqual(found);
    });

    it('TC-6-38 AC-US04-11 is not for participants, and hides who cannot be invited', async () => {
      await call('get', 'users/search?q=an', chi).expect(403);
      await owner.addUser({ fullName: 'Vũ Khóa', status: 'LOCKED', password: false });
      await owner.addUser({ fullName: 'Vũ Nghỉ', status: 'INACTIVE', password: false });
      expect(await search('vũ')).toEqual([]);
    });
  });

  it('TC-6-40 AC-KT12-02 lists the invitations that wait for an answer', async () => {
    const meeting = (day: string, response: 'PENDING' | 'ACCEPTED', more: object = {}) =>
      addMeeting(owner.db, {
        organizerId: binh.id,
        roomId: rooms.hoaCuc.id,
        start: `${day} 09:00`,
        end: `${day} 10:00`,
        expected: 2,
        guests: [{ id: an.id, response }],
        ...more,
      });
    const far = await meeting('2027-03-01', 'PENDING');
    const near = await meeting('2026-12-30', 'PENDING');
    await meeting('2026-12-31', 'ACCEPTED');
    await meeting('2027-01-01', 'PENDING', { status: 'CANCELLED' });
    await meeting('2026-12-27', 'PENDING');
    const waiting = async () =>
      (
        (await call('get', 'meetings/unanswered', an).expect(200)).body as { items: Body[] }
      ).items.map(({ id }) => id);
    expect(await waiting()).toEqual([near, far]);
    await respond(an, 'DECLINED', near).expect(200);
    expect(await waiting()).toEqual([far]);
  });
});
