import 'reflect-metadata';
import { ConsoleLogger } from '@nestjs/common';
import { createApp } from './app.js';
import { loadConfig } from './platform/config.js';

const config = loadConfig(process.env);
const app = await createApp(config, { logger: new ConsoleLogger({ json: true }) });
await app.listen(config.port);
