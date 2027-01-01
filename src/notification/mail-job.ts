import {
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import { CompanyDatabases } from '../platform/database/company-databases.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { AccountComposers, Composers } from './composers.js';
import type { Outcome } from './deliver.js';
import { Mailer } from './mailer.js';
import { Outboxes } from './outboxes.js';
import { describe } from './retry.js';
import { sendNextAccountEmail } from './send-account-emails.js';
import { dropWaiting, sendNextNotice } from './send-notices.js';

const EVERY = 10_000;
/** The others of that company wait for the next run, so that one company does not hold up the rest. */
const MOST_AT_ONCE = 50;

/** Sends what is waiting, company by company. */
@Injectable()
export class MailJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Mail');
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;
  private stopping = false;

  constructor(
    private readonly platform: PlatformDatabase,
    private readonly companies: CompanyDatabases,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly composers: Composers,
    private readonly accountComposers: AccountComposers,
    private readonly outboxes: Outboxes,
    private readonly mailer: Mailer,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.runJobs) return;
    if (!this.config.mail) this.logger.warn('SMTP_URL is not set: no emails are sent');
    this.timer = setInterval(() => void this.run(), EVERY);
    void this.run();
  }

  /** Before the databases close, so that an email that was sent is also written down as sent. */
  async beforeApplicationShutdown() {
    this.stopping = true;
    clearInterval(this.timer);
    await this.running;
    this.mailer.close();
  }

  /** Does nothing while the run before it is still going. */
  run() {
    this.running ??= this.runOnce().finally(() => (this.running = undefined));
    return this.running;
  }

  private async runOnce() {
    let companies: { id: string }[];
    try {
      // First, because somebody is waiting for the link to sign in.
      if (!(await this.sendForAccounts())) return;
      companies = await this.platform.selectFrom('companies').select('id').orderBy('id').execute();
    } catch (error) {
      this.logger.warn(`Skipped this time: ${describe(error)}`);
      return;
    }
    for (const { id } of companies) {
      try {
        if (!(await this.sendFor(id))) return;
      } catch (error) {
        // Only the kind: the message of a database error may carry what people wrote.
        this.logger.error({ companyId: id, error: describe(error) });
      }
    }
  }

  private async sendForAccounts() {
    if (!this.config.mail) {
      await dropWaiting(this.platform, 'account_emails', this.clock.now());
      return true;
    }
    return this.sendUpTo(MOST_AT_ONCE, () =>
      sendNextAccountEmail(this.platform, this.accountComposers, this.mailer, this.clock.now()),
    );
  }

  private async sendFor(companyId: string) {
    const db = this.companies.open(companyId);
    if (!this.config.mail) {
      await dropWaiting(db, 'notifications', this.clock.now());
      for (const outbox of this.outboxes.all) await outbox.drop(db, this.clock.now());
      return true;
    }
    for (const outbox of this.outboxes.all) {
      const sendNext = () => outbox.sendNext(db, this.mailer, this.clock.now());
      if (!(await this.sendUpTo(MOST_AT_ONCE, sendNext))) return false;
    }
    return this.sendUpTo(MOST_AT_ONCE, () =>
      sendNextNotice(db, this.composers, this.mailer, this.clock.now()),
    );
  }

  /** False when the mail service does not answer: trying the others now would only take longer. */
  private async sendUpTo(most: number, sendNext: () => Promise<Outcome>): Promise<boolean> {
    for (let count = 0; count < most && !this.stopping; count++) {
      const outcome = await sendNext();
      if (outcome === 'NOTHING_LEFT') return true;
      if (outcome === 'NOT_TAKEN') {
        this.logger.warn({ notTaken: 1 });
        return false;
      }
    }
    return !this.stopping;
  }
}
