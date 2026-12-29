import { Body, Controller, Post } from '@nestjs/common';
import { SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { bookMeeting, Meeting, NewMeeting } from './book-meeting.js';

@Controller('meetings')
export class MeetingsController {
  constructor(
    private readonly db: Database,
    private readonly config: Config,
    private readonly clock: Clock,
  ) {}

  @Post()
  @Access(['ORGANIZER', 'ADMIN'])
  @Returns(Meeting)
  book(@Body(new ZodPipe(NewMeeting)) input: NewMeeting, @SignedInUser() user: CurrentUser) {
    return bookMeeting(this.db, this.config, this.clock.now(), user, input);
  }
}
