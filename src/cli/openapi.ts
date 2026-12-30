import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { writeFile } from 'node:fs/promises';
import { createApp } from '../app.js';
import { loadConfig } from '../platform/config.js';
import { describeApi } from '../platform/http/openapi.js';

// Only the declarations are read: nothing listens and the database is never opened.
const config = loadConfig({
  NODE_ENV: 'development',
  APP_URL: 'http://localhost',
  DATABASE_URL: 'postgresql://localhost/unused',
  PLATFORM_DATABASE_URL: 'postgresql://localhost/unused',
});
const app = await createApp(config, { logger: new ConsoleLogger({ logLevels: ['error'] }) });
await writeFile('openapi.json', `${JSON.stringify(describeApi(app), null, 2)}\n`);
await app.close();
