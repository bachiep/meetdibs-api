import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type BeforeApplicationShutdown,
} from '@nestjs/common';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import { CompanyDatabases } from '../platform/database/company-databases.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { Heartbeat } from '../platform/heartbeat.js';
import { Moments } from './moment.js';
import { releaseRooms } from './release-rooms.js';

const EVERY = 30_000;

const nameOf = (error: unknown) => (error instanceof Error ? error.name : 'error');

/** Gives rooms back in every company, one after the other. */
@Injectable()
export class RoomReleaseJob implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('RoomRelease');
  private timer: NodeJS.Timeout | undefined;
  private running: Promise<void> | undefined;

  constructor(
    private readonly platform: PlatformDatabase,
    private readonly companies: CompanyDatabases,
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly moments: Moments,
    private readonly heartbeat: Heartbeat,
  ) {}

  onApplicationBootstrap() {
    if (!this.config.runJobs) return;
    this.heartbeat.expectFrom(this.clock.now());
    this.timer = setInterval(() => void this.run(), EVERY);
    void this.run();
  }

  /** Before the databases close, so that a release is not cut off half way. */
  async beforeApplicationShutdown() {
    clearInterval(this.timer);
    await this.running;
  }

  /** Does nothing while the run before it is still going. */
  run() {
    this.running ??= this.runOnce().finally(() => (this.running = undefined));
    return this.running;
  }

  private async runOnce() {
    let companies: { id: string }[];
    try {
      companies = await this.platform.selectFrom('companies').select('id').orderBy('id').execute();
    } catch (error) {
      this.logger.warn(`Skipped this time: ${nameOf(error)}`);
      return;
    }
    let worked = companies.length === 0;
    for (const { id } of companies) {
      try {
        const { released, failures } = await releaseRooms(
          this.companies.open(id),
          this.moments.current(),
        );
        if (released > 0) this.logger.log({ companyId: id, released });
        for (const { meetingId, error } of failures) {
          this.logger.error({ companyId: id, meetingId, error: nameOf(error) });
        }
        worked = true;
      } catch (error) {
        // Only the name: the message of a database error may carry what people wrote.
        this.logger.error({ companyId: id, error: nameOf(error) });
      }
    }
    if (worked) this.heartbeat.beat(this.clock.now());
  }
}
