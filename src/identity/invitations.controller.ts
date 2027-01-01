import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Clock } from '../platform/clock.js';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { PageQuery } from '../platform/http/page.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { CompanyDb, SignedInUser } from './access.guard.js';
import {
  invite,
  InvitationList,
  InviteInput,
  InviteResult,
  listInvitations,
  resendInvitation,
  withdrawInvitation,
} from './invitations.js';
import type { CurrentUser } from './sessions.js';

const Id = new ZodPipe(z.uuid());

@Controller('invitations')
@Access(['ADMIN'])
export class InvitationsController {
  constructor(private readonly clock: Clock) {}

  @Get()
  @Returns(InvitationList)
  list(@CompanyDb() db: Database, @Query(new ZodPipe(PageQuery)) query: PageQuery) {
    return listInvitations(db, this.clock.now(), query);
  }

  @Post()
  @HttpCode(200)
  @Returns(InviteResult)
  invite(
    @CompanyDb() db: Database,
    @SignedInUser() actor: CurrentUser,
    @Body(new ZodPipe(InviteInput)) input: z.infer<typeof InviteInput>,
  ) {
    return invite(db, this.clock.now(), actor.id, input);
  }

  @Post(':id/resend')
  @HttpCode(204)
  async resend(@CompanyDb() db: Database, @Param('id', Id) id: string) {
    await resendInvitation(db, this.clock.now(), id);
  }

  @Delete(':id')
  @HttpCode(204)
  async withdraw(
    @CompanyDb() db: Database,
    @SignedInUser() actor: CurrentUser,
    @Param('id', Id) id: string,
  ) {
    await withdrawInvitation(db, actor.id, id);
  }
}
