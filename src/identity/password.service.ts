import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'kysely';
import { Clock } from '../platform/clock.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { AppError } from '../platform/errors.js';
import { queueAccountEmail } from './account-emails.js';
import { AttemptLimiter } from './attempt-limiter.js';
import { hashPassword, UNUSABLE_HASH, verifyPassword } from './password.js';
import { isCommonPassword, refusePassword } from './password-rules.js';
import { findResetToken, lockAccount, useResetToken } from './reset-tokens.js';
import { savePassword } from './save-password.js';
import { networkOf } from './visitor-network.js';

const HOUR = 60 * 60_000;
const LINKS_PER_HOUR = 3;

const tooOften = (waitMs: number) =>
  new AppError('RATE_LIMITED', 'Bạn đã thử quá nhiều lần. Vui lòng thử lại sau.', {
    retryAfterSeconds: Math.ceil(waitMs / 1000),
  });
// One message for every reason, so that it tells nothing about a link somebody found.
const deadLink = () =>
  new AppError('INVALID_STATE', 'Liên kết đã hết hạn hoặc đã được dùng. Hãy yêu cầu liên kết mới.');

@Injectable()
export class PasswordService {
  private readonly logger = new Logger('Password');
  /** One address asking for many emails. Wide enough for the people of an office who share it. */
  private readonly networks = new AttemptLimiter({
    max: 100,
    windowMs: 15 * 60_000,
    maxKeys: 10_000,
  });
  private readonly guesses = new AttemptLimiter({
    max: 5,
    windowMs: 15 * 60_000,
    maxKeys: 10_000,
  });

  constructor(
    private readonly platform: PlatformDatabase,
    private readonly clock: Clock,
  ) {}

  /** Answers before it has looked, so that the time it takes does not tell who has an account. */
  askForLink(email: string, address: string) {
    const now = this.clock.now();
    const waitMs = this.networks.take(networkOf(address), now.getTime());
    if (waitMs > 0) throw tooOften(waitMs);
    this.queueLink(email, now).catch((error: unknown) =>
      this.logger.error(`No link: ${error instanceof Error ? error.name : 'error'}`),
    );
  }

  private queueLink = (email: string, now: Date) =>
    this.platform.transaction().execute(async (trx) => {
      const account = await trx
        .selectFrom('accounts')
        .select('id')
        .where(sql`lower(email)`, '=', email)
        .executeTakeFirst();
      if (!account) return;
      // Requests sent together are counted one after the other.
      await lockAccount(trx, account.id);
      const { count } = await trx
        .selectFrom('account_emails')
        .select((row) => row.fn.countAll<string>().as('count'))
        .where('account_id', '=', account.id)
        .where('type', '=', 'PASSWORD_RESET')
        .where('created_at', '>', new Date(now.getTime() - HOUR))
        .executeTakeFirstOrThrow();
      if (Number(count) >= LINKS_PER_HOUR) return;
      await queueAccountEmail(trx, account.id, 'PASSWORD_RESET', now);
    });

  async reset(token: string, password: string) {
    const now = this.clock.now();
    const account = await findResetToken(this.platform, token, now);
    if (!account) throw deadLink();
    if (isCommonPassword(password, account.email)) throw refusePassword('password', 'common');
    const passwordHash = await hashPassword(password);
    await this.platform.transaction().execute(async (trx) => {
      await lockAccount(trx, account.accountId);
      if (!(await useResetToken(trx, token, this.clock.now()))) throw deadLink();
      await savePassword(trx, {
        accountId: account.accountId,
        passwordHash,
        now,
        action: 'PASSWORD_RESET',
        byOwner: true,
      });
    });
  }

  async change(accountId: string, session: string, current: string, password: string) {
    const now = this.clock.now();
    const waitMs = this.guesses.take(accountId, now.getTime());
    if (waitMs > 0) throw tooOften(waitMs);
    const account = await this.platform
      .selectFrom('accounts as a')
      .leftJoin('user_credentials as c', 'c.account_id', 'a.id')
      .select(['a.email', 'c.password_hash as oldHash'])
      .where('a.id', '=', accountId)
      .executeTakeFirstOrThrow();
    if (!(await verifyPassword(current, account.oldHash ?? UNUSABLE_HASH))) {
      throw refusePassword('currentPassword', 'wrong');
    }
    this.guesses.clear(accountId);
    if (isCommonPassword(password, account.email)) throw refusePassword('newPassword', 'common');
    const passwordHash = await hashPassword(password);
    await this.platform.transaction().execute(async (trx) => {
      await lockAccount(trx, accountId);
      const unchanged = await trx
        .selectFrom('user_credentials')
        .select('account_id')
        .where('account_id', '=', accountId)
        .where('password_hash', '=', account.oldHash) // not changed since it was checked
        .forUpdate()
        .executeTakeFirst();
      if (!unchanged) throw refusePassword('currentPassword', 'wrong');
      await savePassword(trx, {
        accountId,
        passwordHash,
        now,
        action: 'PASSWORD_CHANGED',
        byOwner: true,
        keepSession: session,
      });
    });
  }
}
