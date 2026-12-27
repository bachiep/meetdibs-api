import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { Clock } from '../platform/clock.js';
import { Database } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { AttemptLimiter } from './attempt-limiter.js';
import { UNUSABLE_HASH, verifyPassword } from './password.js';
import { findSessionUser, insertSession, type CurrentUser } from './sessions.js';

const MAX_FAILURES_IN_A_ROW = 100;

// One message for every reason, so that it does not tell which emails have an account.
const refused = () => new AppError('UNAUTHENTICATED', 'Email hoặc mật khẩu không đúng.');

@Injectable()
export class AuthService {
  private readonly attempts = new AttemptLimiter({
    max: 5,
    windowMs: 15 * 60_000,
    maxKeys: 10_000,
  });

  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async login(
    email: string,
    password: string,
    address: string,
  ): Promise<{ token: string; user: CurrentUser }> {
    const now = this.clock.now();
    const key = `${address} ${email}`;
    // Counted before the check, so that guesses sent together are all counted.
    const waitMs = this.attempts.take(key, now.getTime());
    if (waitMs > 0) {
      throw new AppError('RATE_LIMITED', 'Bạn đã nhập sai nhiều lần. Vui lòng thử lại sau.', {
        retryAfterSeconds: Math.ceil(waitMs / 1000),
      });
    }

    const account = await this.db
      .selectFrom('users as u')
      .innerJoin('user_credentials as c', 'c.user_id', 'u.id')
      .select(['u.id', 'c.password_hash'])
      .where(sql`lower(u.email)`, '=', email)
      .executeTakeFirst();
    const matches = await verifyPassword(password, account?.password_hash ?? UNUSABLE_HASH);
    if (!account) throw refused();
    if (!matches) {
      await this.db
        .updateTable('user_credentials')
        .set({ failed_attempts: sql`failed_attempts + 1` })
        .where('user_id', '=', account.id)
        .execute();
      throw refused();
    }

    const signedIn = await this.startSession(account.id, account.password_hash, now);
    this.attempts.clear(key);
    return signedIn;
  }

  private startSession(userId: string, passwordHash: string, now: Date) {
    return this.db.transaction().execute(async (trx) => {
      // Waits for a change of status in progress; whoever locks the account then deletes sessions.
      const active = await trx
        .selectFrom('users')
        .select('id')
        .where('id', '=', userId)
        .where('status', '=', 'ACTIVE')
        .forShare()
        .executeTakeFirst();
      if (!active) throw refused();
      const credentials = await trx
        .updateTable('user_credentials')
        .set({ failed_attempts: 0 })
        .where('user_id', '=', userId)
        .where('password_hash', '=', passwordHash) // not changed since it was checked
        .where('failed_attempts', '<', MAX_FAILURES_IN_A_ROW)
        .executeTakeFirstOrThrow();
      if (credentials.numUpdatedRows === 0n) throw refused();

      const token = await insertSession(trx, userId, now);
      const user = await findSessionUser(trx, token, now);
      if (!user) throw refused();
      return { token, user };
    });
  }
}
