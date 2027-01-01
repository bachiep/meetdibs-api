import type { Server } from 'node:http';
import type { LoggerService, Type } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import type { Mailer } from '../../src/notification/mailer.js';
import type { Clock } from '../../src/platform/clock.js';
import { loadConfig } from '../../src/platform/config.js';
import { COMPANY } from './company.js';
import { createTestDatabase } from './database.js';

export const WEB = 'http://localhost:5173';

/** Calls the API the way the web app does: every request names the company of its tab. */
export const api = (server: Server, companyId = COMPANY) =>
  request.agent(server).set('Company-Id', companyId);

/** Keeps everything the app logs, so tests can check what does and does not reach the log. */
export class MemoryLogger implements LoggerService {
  readonly lines: string[] = [];
  private readonly add = (...parts: unknown[]) => void this.lines.push(JSON.stringify(parts));
  log = this.add;
  warn = this.add;
  error = this.add;
}

interface Options {
  env?: Record<string, string>;
  controllers?: Type[];
  clock?: Clock;
  mailer?: Mailer;
}

/** The real app on its own database, configured exactly as in production. */
export async function startApp({ env = {}, controllers = [], clock, mailer }: Options = {}) {
  const database = await createTestDatabase();
  const logger = new MemoryLogger();
  const config = loadConfig({
    NODE_ENV: 'test',
    APP_URL: WEB,
    DATABASE_URL: database.url('meetdibs_app'),
    PLATFORM_DATABASE_URL: database.url('meetdibs_platform'),
    // Tests run the jobs themselves, at the time they set.
    RUN_JOBS: 'false',
    ...env,
  });
  const app: NestExpressApplication = await createApp(config, {
    logger,
    controllers,
    ...(clock && { clock }),
    ...(mailer && { mailer }),
  });
  await app.listen(0, '127.0.0.1');
  return {
    app,
    database,
    logger,
    server: app.getHttpServer(),
    stop: async () => {
      await app.close();
      await database.drop();
    },
  };
}
