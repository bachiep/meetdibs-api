import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Clock } from '../platform/clock.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { AppError } from '../platform/errors.js';
import { queueAccountEmail } from './account-emails.js';
import { AttemptLimiter } from './attempt-limiter.js';
import { listMyCompanies, type MyCompanies } from './companies.js';
import { UNUSABLE_HASH, verifyPassword } from './password.js';
import { MAX_FAILURES_IN_A_ROW } from './password-rules.js';
import { insertSession } from './sessions.js';
import { networkOf } from './visitor-network.js';

// One message for every reason, so that it does not tell which emails have an account.
const refused = () => new AppError('UNAUTHENTICATED', 'Email hoặc mật khẩu không đúng.');

@Injectable()
export class AuthService {
  private readonly attempts = new AttemptLimiter({
    max: 5,
    windowMs: 15 * 60_000,
    maxKeys: 10_000,
  });
  /** One address trying many emails. Wide enough for the people of an office who share it. */
  private readonly networks = new AttemptLimiter({
    max: 100,
    windowMs: 15 * 60_000,
    maxKeys: 10_000,
  });

  constructor(
    private readonly platform: PlatformDatabase,
    private readonly clock: Clock,
  ) {}

  /** Lets in everyone who knows the password; what they may open is decided company by company. */
  async login(
    email: string,
    password: string,
    address: string,
  ): Promise<{ token: string; companies: MyCompanies }> {
    const now = this.clock.now();
    const network = networkOf(address);
    const key = `${network} ${email}`;
    // Counted before the check, so that guesses sent together are all counted.
    // The account first: someone who keeps trying one account does not use up the shared address.
    const waitMs =
      this.attempts.take(key, now.getTime()) || this.networks.take(network, now.getTime());
    if (waitMs > 0) {
      throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai nhiều lần. Vui lòng thử lại sau.', {
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
    }

    const account = await this.platform
      .selectFrom('accounts as a')
      .innerJoin('user_credentials as c', 'c.account_id', 'a.id')
      .select(['a.id', 'c.password_hash'])
      .where(sql`lower(a.email)`, '=', email)
      .executeTakeFirst();
    const matches = await verifyPassword(password, account?.password_hash ?? UNUSABLE_HASH);
    if (!account) throw refused();
    if (!matches) {
      const failed = await this.platform
        .updateTable('user_credentials')
        .set({ failed_attempts: sql`failed_attempts + 1` })
        .where('account_id', '=', account.id)
        .returning('failed_attempts as times')
        .executeTakeFirst();
      if (failed?.times === MAX_FAILURES_IN_A_ROW) {
        await queueAccountEmail(this.platform, account.id, 'PASSWORD_CLOSED', now);
      }
      throw refused();
    }

    const signedIn = await this.startSession(account.id, account.password_hash, now);
    this.attempts.clear(key);
    this.networks.giveBack(network);
    return signedIn;
  }

  private startSession(accountId: string, passwordHash: string, now: Date) {
    return this.platform.transaction().execute(async (trx) => {
      const credentials = await trx
        .updateTable('user_credentials')
        .set({ failed_attempts: 0 })
        .where('account_id', '=', accountId)
        .where('password_hash', '=', passwordHash) // not changed since it was checked
        .where('failed_attempts', '<', MAX_FAILURES_IN_A_ROW)
        .executeTakeFirstOrThrow();
      if (credentials.numUpdatedRows === 0n) throw refused();
      const token = await insertSession(trx, accountId, now);
      return { token, companies: await listMyCompanies(trx, accountId) };
    });
  }
}
