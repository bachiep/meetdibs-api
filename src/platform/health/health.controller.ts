import { Controller, Get, HttpStatus, Res } from '@nestjs/common';
import type { Response } from 'express';
import { sql } from 'kysely';
import { Access } from '../http/access.js';
import { CompanyDatabases } from '../database/company-databases.js';
import { PlatformDatabase } from '../database/platform-database.js';

const NO_COMPANY = '00000000-0000-0000-0000-000000000000';

@Access('PUBLIC')
@Controller('health')
export class HealthController {
  constructor(
    private readonly companies: CompanyDatabases,
    private readonly platform: PlatformDatabase,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready(@Res({ passthrough: true }) response: Response) {
    try {
      // Both accounts, because each has its own password.
      await Promise.all(
        [this.companies.open(NO_COMPANY), this.platform].map((db) => sql`SELECT 1`.execute(db)),
      );
      return { status: 'ok' };
    } catch {
      response.status(HttpStatus.SERVICE_UNAVAILABLE);
      return { status: 'unavailable' };
    }
  }
}
