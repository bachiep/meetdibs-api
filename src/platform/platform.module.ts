import {
  Global,
  Inject,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { Clock } from './clock.js';
import { Config } from './config.js';
import { CompanyDatabases, PooledCompanyDatabases } from './database/company-databases.js';
import { openDatabase } from './database/database.js';
import { PlatformDatabase } from './database/platform-database.js';
import { Heartbeat } from './heartbeat.js';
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
        Heartbeat,
        {
          provide: CompanyDatabases,
          useFactory: () => new PooledCompanyDatabases(config.databaseUrl),
        },
        { provide: PlatformDatabase, useFactory: () => openDatabase(config.platformDatabaseUrl) },
      ],
      exports: [Config, Clock, Heartbeat, CompanyDatabases, PlatformDatabase],
    };
  }

  constructor(
    @Inject(CompanyDatabases) private readonly companies: PooledCompanyDatabases,
    private readonly platform: PlatformDatabase,
  ) {}

  /** Runs after the server has finished its open requests. */
  async onApplicationShutdown() {
    await Promise.all([this.companies.destroy(), this.platform.destroy()]);
  }
}
