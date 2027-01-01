import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CompanyDb, SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Config } from '../platform/config.js';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { bookMeeting, NewMeeting } from './book-meeting.js';
import { cancelMeeting, Cancellation, CancelReasons, listCancelReasons } from './cancel-meeting.js';
import { changeMeeting, MeetingChanges } from './change-meeting.js';
import { changeOrganizer, NewOrganizer } from './change-organizer.js';
import {
  listMeetings,
  listUnanswered,
  Meeting,
  MeetingList,
  MeetingsQuery,
  readMeeting,
} from './meetings.js';
import { Moments } from './moment.js';
import { inviteToMeeting, NewGuests, NewResponse, respond, uninvite } from './participants.js';

@Controller('meetings')
@Access('SIGNED_IN')
export class MeetingsController {
  constructor(
    private readonly config: Config,
    private readonly moments: Moments,
  ) {}

  @Get()
  @Returns(MeetingList)
  list(
    @CompanyDb() db: Database,
    @Query(new ZodPipe(MeetingsQuery)) query: MeetingsQuery,
    @SignedInUser() user: CurrentUser,
  ) {
    return listMeetings(db, this.moments.current(), user, query);
  }

  /** Before `:id`, which would take it for an id. */
  @Get('unanswered')
  @Returns(MeetingList)
  unanswered(@CompanyDb() db: Database, @SignedInUser() user: CurrentUser) {
    return listUnanswered(db, this.moments.current(), user);
  }

  @Get(':id')
  @Returns(Meeting)
  read(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @SignedInUser() user: CurrentUser,
  ) {
    return readMeeting(db, this.moments.current(), user, id);
  }

  @Post()
  @Access(['ORGANIZER', 'ADMIN'])
  @Returns(Meeting)
  book(
    @CompanyDb() db: Database,
    @Body(new ZodPipe(NewMeeting)) input: NewMeeting,
    @SignedInUser() user: CurrentUser,
  ) {
    return bookMeeting(db, this.config, this.moments.current(), user, input);
  }

  @Patch(':id')
  @Access(['ORGANIZER', 'ADMIN'])
  @Returns(Meeting)
  change(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(MeetingChanges)) changes: MeetingChanges,
    @SignedInUser() user: CurrentUser,
  ) {
    return changeMeeting(db, this.config, this.moments.current(), user, id, changes);
  }

  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @Access(['ORGANIZER', 'ADMIN'])
  @Returns(Meeting)
  cancel(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(Cancellation)) cancellation: Cancellation,
    @SignedInUser() user: CurrentUser,
  ) {
    return cancelMeeting(db, this.moments.current(), user, id, cancellation);
  }

  @Post(':id/participants')
  @HttpCode(HttpStatus.OK)
  @Access(['ORGANIZER', 'ADMIN'])
  @Returns(Meeting)
  invite(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewGuests)) guests: NewGuests,
    @SignedInUser() user: CurrentUser,
  ) {
    return inviteToMeeting(db, this.moments.current(), user, id, guests);
  }

  @Delete(':id/participants/:userId')
  @Access(['ORGANIZER', 'ADMIN'])
  @Returns(Meeting)
  uninvite(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Param('userId', new ZodPipe(z.uuid())) guestId: string,
    @SignedInUser() user: CurrentUser,
  ) {
    return uninvite(db, this.moments.current(), user, id, guestId);
  }

  /** For whoever was invited, about themselves. */
  @Put(':id/response')
  @Returns(Meeting)
  respond(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewResponse)) response: NewResponse,
    @SignedInUser() user: CurrentUser,
  ) {
    return respond(db, this.moments.current(), user, id, response);
  }

  @Put(':id/organizer')
  @Access(['ADMIN'])
  @Returns(Meeting)
  giveTo(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewOrganizer)) organizer: NewOrganizer,
    @SignedInUser() user: CurrentUser,
  ) {
    return changeOrganizer(db, this.moments.current(), user, id, organizer);
  }
}

@Controller('cancel-reasons')
@Access('SIGNED_IN')
export class CancelReasonsController {
  @Get()
  @Returns(CancelReasons)
  list(@CompanyDb() db: Database) {
    return listCancelReasons(db);
  }
}
