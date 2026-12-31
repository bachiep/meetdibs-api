import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { CompanyDb, SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { CheckIn, checkIn, CheckInAnswer, checkOut } from './check-in.js';
import { Meeting } from './meetings.js';
import { Moments } from './moment.js';

@Controller()
@Access('SIGNED_IN')
export class CheckInController {
  constructor(private readonly moments: Moments) {}

  @Post('rooms/:id/check-in')
  @HttpCode(HttpStatus.OK)
  @Returns(CheckInAnswer)
  checkIn(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) roomId: string,
    @Body(new ZodPipe(CheckIn)) input: CheckIn,
    @SignedInUser() user: CurrentUser,
  ) {
    return checkIn(db, this.moments.current(), user, roomId, input);
  }

  @Post('meetings/:id/check-out')
  @HttpCode(HttpStatus.OK)
  @Returns(Meeting)
  checkOut(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @SignedInUser() user: CurrentUser,
  ) {
    return checkOut(db, this.moments.current(), user, id);
  }
}
