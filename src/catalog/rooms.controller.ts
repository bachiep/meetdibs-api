import { Controller, Get, Param, Query } from '@nestjs/common';
import { z } from 'zod';
import { SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { PageQuery } from '../platform/http/page.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { getRoom, listRooms, Room, RoomList } from './rooms.js';

const viewer = (user: CurrentUser) => ({ seesRetired: user.roles.includes('ADMIN') });

@Controller('rooms')
@Access('SIGNED_IN')
export class RoomsController {
  constructor(private readonly db: Database) {}

  @Get()
  @Returns(RoomList)
  list(@Query(new ZodPipe(PageQuery)) query: PageQuery, @SignedInUser() user: CurrentUser) {
    return listRooms(this.db, viewer(user), query);
  }

  @Get(':id')
  @Returns(Room)
  get(@Param('id', new ZodPipe(z.uuid())) id: string, @SignedInUser() user: CurrentUser) {
    return getRoom(this.db, viewer(user), id);
  }
}
