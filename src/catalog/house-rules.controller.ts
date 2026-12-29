import { Body, Controller, Get, Put } from '@nestjs/common';
import { SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { HouseRules, NewHouseRules, readHouseRules, writeHouseRules } from './house-rules.js';

@Controller('house-rules')
@Access('SIGNED_IN')
export class HouseRulesController {
  constructor(private readonly db: Database) {}

  @Get()
  @Returns(HouseRules)
  read() {
    return readHouseRules(this.db);
  }

  @Put()
  @Access(['ADMIN'])
  @Returns(HouseRules)
  write(@Body(new ZodPipe(NewHouseRules)) input: NewHouseRules, @SignedInUser() user: CurrentUser) {
    return writeHouseRules(this.db, user.id, input);
  }
}
