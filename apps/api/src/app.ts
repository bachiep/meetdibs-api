import { Module, type LoggerService, type Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { Config } from './platform/config.js';
import { ErrorFilter } from './platform/http/error.filter.js';
import { requestLog } from './platform/http/request-log.js';
import { PlatformModule } from './platform/platform.module.js';

interface Options {
  logger: LoggerService;
  /** Extra controllers, used by tests of the shared HTTP behaviour. */
  controllers?: Type[];
}

@Module({})
class AppModule {}

export async function createApp(config: Config, { logger, controllers = [] }: Options) {
  const app = await NestFactory.create<NestExpressApplication>(
    { module: AppModule, imports: [PlatformModule.register(config)], controllers },
    { logger, bodyParser: false, abortOnError: false },
  );
  app.disable('x-powered-by');
  app.set('trust proxy', config.behindProxy ? 1 : false);
  // Before the body parser, so that a rejected body still gets a request id.
  app.use(requestLog);
  app.useBodyParser('json', { limit: '100kb' });
  app.setGlobalPrefix('api/v1', { exclude: ['health/live', 'health/ready'] });
  app.useGlobalFilters(new ErrorFilter());
  app.enableShutdownHooks();
  return app;
}
