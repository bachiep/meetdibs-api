import { Global, Module, type DynamicModule, type OnApplicationShutdown } from '@nestjs/common';
import { Clock } from './clock.js';
import { Config } from './config.js';
import { Database, openDatabase } from './database/database.js';
import { HealthController } from './health/health.controller.js';

@Global()
@Module({ controllers: [HealthController] })
export class PlatformModule implements OnApplicationShutdown {
  static register(config: Config, clock: Clock): DynamicModule {
    return {
      module: PlatformModule,
      providers: [
        { provide: Config, useValue: config },
        { provide: Clock, useValue: clock },
        { provide: Database, useFactory: () => openDatabase(config.databaseUrl) },
      ],
      exports: [Config, Clock, Database],
    };
  }

  constructor(private readonly db: Database) {}

  /** Runs after the server has finished its open requests. */
  onApplicationShutdown() {
    return this.db.destroy();
  }
}
