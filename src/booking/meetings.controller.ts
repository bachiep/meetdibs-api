import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CompanyDb, SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { bookMeeting, NewMeeting } from './book-meeting.js';
import { listMeetings, Meeting, MeetingList, MeetingsQuery, readMeeting } from './meetings.js';

@Controller('meetings')
@Access('SIGNED_IN')
export class MeetingsController {
  constructor(
    private readonly config: Config,
    private readonly clock: Clock,
  ) {}

  @Get()
  @Returns(MeetingList)
  list(
    @CompanyDb() db: Database,
    @Query(new ZodPipe(MeetingsQuery)) query: MeetingsQuery,
    @SignedInUser() user: CurrentUser,
  ) {
    return listMeetings(db, this.clock.now(), user, query);
  }

  @Get(':id')
  @Returns(Meeting)
  read(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @SignedInUser() user: CurrentUser,
  ) {
    return readMeeting(db, this.clock.now(), user, id);
  }

  @Post()
  @Access(['ORGANIZER', 'ADMIN'])
  @Returns(Meeting)
  book(
    @CompanyDb() db: Database,
    @Body(new ZodPipe(NewMeeting)) input: NewMeeting,
    @SignedInUser() user: CurrentUser,
  ) {
    return bookMeeting(db, this.config, this.clock.now(), user, input);
  }
}
