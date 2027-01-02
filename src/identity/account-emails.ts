import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AccountComposers, type ComposeForAccount } from '../notification/composers.js';
import { timeText } from '../notification/time-text.js';
import { Config } from '../platform/config.js';
import type { Queryable } from '../platform/database/database.js';
import { MAX_FAILURES_IN_A_ROW } from './password-rules.js';
import { insertResetToken, RESET_MINUTES } from './reset-tokens.js';

type AccountEmailType = 'PASSWORD_RESET' | 'PASSWORD_CHANGED' | 'PASSWORD_CLOSED';

export async function queueAccountEmail(
  db: Queryable,
  accountId: string,
  type: AccountEmailType,
  now: Date,
) {
  await db
    .insertInto('account_emails')
    .values({ account_id: accountId, type, scheduled_at: now, created_at: now })
    .execute();
}

/** Writes the emails about signing in, which belong to a person and to no company. */
@Injectable()
export class AccountLetters implements OnModuleInit {
  constructor(
    private readonly composers: AccountComposers,
    private readonly config: Config,
  ) {}

  onModuleInit() {
    this.composers.add('PASSWORD_RESET', this.reset);
    this.composers.add('PASSWORD_CHANGED', this.changed);
    this.composers.add('PASSWORD_CLOSED', this.closed);
  }

  private readonly askForLink = () => ({
    label: 'Đặt lại mật khẩu',
    url: `${this.config.webOrigin}/forgot-password`,
  });

  private readonly reset: ComposeForAccount = async (db, { accountId, id }, now) => {
    const token = await insertResetToken(db, accountId, id, now);
    return {
      subject: 'Đặt lại mật khẩu MeetDibs',
      lines: [
        'Có người vừa yêu cầu đặt lại mật khẩu cho tài khoản MeetDibs dùng email này.',
        `Liên kết dùng được một lần, trong ${RESET_MINUTES} phút.`,
        'Nếu không phải bạn, hãy bỏ qua email này. Mật khẩu hiện tại vẫn giữ nguyên.',
      ],
      // After the #, which browsers send to no server, so that the token is in no log.
      action: {
        label: 'Đặt mật khẩu mới',
        url: `${this.config.webOrigin}/reset-password#${token}`,
      },
    };
  };

  private readonly changed: ComposeForAccount = (_db, { createdAt }) =>
    Promise.resolve({
      subject: 'Mật khẩu đã được đổi',
      lines: [
        `Mật khẩu MeetDibs của bạn được đổi lúc ${timeText(createdAt)}.`,
        'Nếu không phải bạn, hãy đặt lại mật khẩu ngay và báo quản trị viên công ty.',
      ],
      action: this.askForLink(),
    });

  private readonly closed: ComposeForAccount = async (db, { accountId }) => {
    const stillClosed = await db
      .selectFrom('user_credentials')
      .select('account_id')
      .where('account_id', '=', accountId)
      .where('failed_attempts', '>=', MAX_FAILURES_IN_A_ROW)
      .executeTakeFirst();
    if (!stillClosed) return undefined;
    return {
      subject: 'Mật khẩu của bạn đã bị ngừng dùng',
      lines: [
        `Mật khẩu của bạn bị nhập sai ${MAX_FAILURES_IN_A_ROW} lần liên tiếp nên không dùng được nữa.`,
        'Hãy đặt mật khẩu mới để đăng nhập lại.',
      ],
      action: this.askForLink(),
    };
  };
}
