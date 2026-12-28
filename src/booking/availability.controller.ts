import { Controller, Get, Query } from '@nestjs/common';
import { SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Clock } from '../platform/clock.js';
import { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { Availability, AvailabilityQuery, findRooms } from './availability.js';

@Controller('rooms/availability')
@Access('SIGNED_IN')
export class AvailabilityController {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  @Get()
  @Returns(Availability)
  find(
    @Query(new ZodPipe(AvailabilityQuery)) query: AvailabilityQuery,
    @SignedInUser() user: CurrentUser,
  ) {
    return findRooms(this.db, this.clock.now(), user, query);
  }
}
