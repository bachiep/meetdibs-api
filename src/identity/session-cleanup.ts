import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Clock } from '../platform/clock.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { deleteExpiredSessions } from './sessions.js';

const DAY_MS = 24 * 60 * 60_000;

/** Expired sessions are already refused; this only keeps the table small. */
@Injectable()
export class SessionCleanup implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('SessionCleanup');
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly db: PlatformDatabase,
    private readonly clock: Clock,
  ) {}

  onApplicationBootstrap() {
    this.timer = setInterval(() => void this.run(), DAY_MS);
    void this.run();
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }

  private async run() {
    try {
      const deleted = await deleteExpiredSessions(this.db, this.clock.now());
      await this.db
        .deleteFrom('invitation_requests')
        .where('requested_at', '<=', new Date(this.clock.now().getTime() - 60 * 60_000))
        .execute();
      this.logger.log({ deleted });
    } catch (error) {
      this.logger.warn(`Skipped until tomorrow: ${error instanceof Error ? error.name : 'error'}`);
    }
  }
}
