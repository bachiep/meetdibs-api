import { Module, type LoggerService, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import cookieParser from 'cookie-parser';
import { BookingModule } from './booking/booking.module.js';
import { CatalogModule } from './catalog/catalog.module.js';
import { IdentityModule } from './identity/identity.module.js';
import type { Mailer } from './notification/mailer.js';
import { NotificationModule } from './notification/notification.module.js';
import { systemClock, type Clock } from './platform/clock.js';
import type { Config } from './platform/config.js';
import { ErrorFilter } from './platform/http/error.filter.js';
import { requestLog } from './platform/http/request-log.js';
import { PlatformModule } from './platform/platform.module.js';

interface Options {
  logger: LoggerService;
  clock?: Clock;
  /** Instead of the mail service in the configuration, used by tests. */
  mailer?: Mailer;
  /** Extra controllers, used by tests of the shared HTTP behaviour. */
  controllers?: Type[];
}

@Module({})
class AppModule {}

export async function createApp(
  config: Config,
  { logger, clock = systemClock, mailer, controllers = [] }: Options,
) {
  const app = await NestFactory.create<NestExpressApplication>(
    {
      module: AppModule,
      imports: [
        PlatformModule.register(config, clock),
        NotificationModule.register(config, mailer),
        IdentityModule,
        BookingModule, // before the catalog: `rooms/availability` would be read as `rooms/:id`
        CatalogModule,
      ],
      controllers,
    },
    { logger, bodyParser: false, abortOnError: false },
  );
  app.disable('x-powered-by');
  app.set('trust proxy', config.behindProxy ? 1 : false);
  // Before the body parser, so that a rejected body still gets a request id.
  app.use(requestLog);
  app.use(cookieParser());
  app.useBodyParser('json', { limit: '100kb' });
  app.setGlobalPrefix('api/v1', { exclude: ['health/live', 'health/ready'] });
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();
  return app;
}
