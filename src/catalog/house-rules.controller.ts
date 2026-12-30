import { Body, Controller, Get, Put } from '@nestjs/common';
import { CompanyDb, SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { HouseRules, NewHouseRules, readHouseRules, writeHouseRules } from './house-rules.js';

@Controller('house-rules')
@Access('SIGNED_IN')
export class HouseRulesController {
  @Get()
  @Returns(HouseRules)
  read(@CompanyDb() db: Database) {
    return readHouseRules(db);
  }

  @Put()
  @Access(['ADMIN'])
  @Returns(HouseRules)
  write(
    @CompanyDb() db: Database,
    @Body(new ZodPipe(NewHouseRules)) input: NewHouseRules,
    @SignedInUser() user: CurrentUser,
  ) {
    return writeHouseRules(db, user.id, input);
  }
}
