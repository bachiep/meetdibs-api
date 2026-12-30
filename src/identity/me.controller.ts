import { Controller, Get } from '@nestjs/common';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { SignedInAccount } from './access.guard.js';
import { listMyCompanies, MyCompanies } from './companies.js';

/** What belongs to the person, whichever company they work for. */
@Controller('me')
@Access('ACCOUNT')
export class MeController {
  constructor(private readonly platform: PlatformDatabase) {}

  @Get('companies')
  @Returns(MyCompanies)
  companies(@SignedInAccount() accountId: string) {
    return listMyCompanies(this.platform, accountId);
  }
}
