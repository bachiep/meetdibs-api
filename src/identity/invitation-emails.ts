import { Injectable, type OnModuleInit } from '@nestjs/common';
import { deliver, whileSending, type Outcome } from '../notification/deliver.js';
import type { Letter } from '../notification/letter.js';
import type { Mailer } from '../notification/mailer.js';
import { Outboxes, type Outbox } from '../notification/outboxes.js';
import { Config } from '../platform/config.js';
import type { Database, Queryable } from '../platform/database/database.js';
import { INVITATION_HOURS } from './invitations.js';
import { hashToken, newToken } from './sessions.js';

/** Sends invitations. They go to people who are in no table of users yet. */
@Injectable()
export class InvitationEmails implements OnModuleInit, Outbox {
  constructor(
    private readonly outboxes: Outboxes,
    private readonly config: Config,
  ) {}

  onModuleInit() {
    this.outboxes.add(this);
  }

  sendNext(db: Database, mailer: Mailer, now: Date): Promise<Outcome> {
    return whileSending(db, async (trx) => {
      const row = await trx
        .selectFrom('invitations as i')
        .innerJoin('companies as c', 'c.id', 'i.company_id')
        .innerJoin('users as u', 'u.id', 'i.invited_by')
        .select(['i.id', 'i.email', 'i.attempts', 'c.name as company', 'u.full_name as inviter'])
        .where('i.status', '=', 'PENDING')
        .where('i.scheduled_at', '<=', now)
        .orderBy('i.scheduled_at')
        .orderBy('i.id')
        .limit(1)
        .forUpdate('i')
        .skipLocked()
        .executeTakeFirst();
      if (!row) return 'NOTHING_LEFT';
      return deliver(
        mailer,
        row,
        now,
        () => this.compose(trx, row, now),
        (values) => trx.updateTable('invitations').set(values).where('id', '=', row.id).execute(),
      );
    });
  }

  /** The administrator sees that it did not go out, and can send it again later. */
  async drop(db: Database, now: Date) {
    await db
      .updateTable('invitations')
      .set({ status: 'FAILED', last_error: 'NO_MAIL_SERVICE' })
      .where('status', '=', 'PENDING')
      .where('scheduled_at', '<=', now)
      .execute();
  }

  private async compose(
    db: Queryable,
    { id, company, inviter }: { id: string; company: string; inviter: string },
    now: Date,
  ): Promise<Letter> {
    const token = newToken();
    await db
      .updateTable('invitations')
      .set({
        token_hash: hashToken(token),
        expires_at: new Date(now.getTime() + INVITATION_HOURS * 60 * 60_000),
      })
      .where('id', '=', id)
      .execute();
    return {
      subject: `Mời bạn vào ${company} trên MeetDibs`,
      lines: [
        `${inviter} mời bạn dùng MeetDibs để đặt phòng họp ở ${company}.`,
        `Liên kết dùng được một lần, trong ${INVITATION_HOURS} giờ.`,
        'Nếu bạn không biết người mời, hãy bỏ qua email này.',
      ],
      // After the #, which browsers send to no server, so that the token is in no log.
      action: { label: 'Xem lời mời', url: `${this.config.webOrigin}/invitation#${token}` },
    };
  }
}
