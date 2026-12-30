import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CompanyDb, SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { PageQuery } from '../platform/http/page.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import {
  addRoom,
  changeRoom,
  getRoom,
  listRooms,
  NewRoom,
  Room,
  RoomChanges,
  RoomList,
} from './rooms.js';

const viewer = (user: CurrentUser) => ({ seesRetired: user.roles.includes('ADMIN') });

@Controller('rooms')
@Access('SIGNED_IN')
export class RoomsController {
  @Get()
  @Returns(RoomList)
  list(
    @CompanyDb() db: Database,
    @Query(new ZodPipe(PageQuery)) query: PageQuery,
    @SignedInUser() user: CurrentUser,
  ) {
    return listRooms(db, viewer(user), query);
  }

  @Get(':id')
  @Returns(Room)
  get(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @SignedInUser() user: CurrentUser,
  ) {
    return getRoom(db, viewer(user), id);
  }

  @Post()
  @Access(['ADMIN'])
  @Returns(Room)
  add(@CompanyDb() db: Database, @Body(new ZodPipe(NewRoom)) input: NewRoom) {
    return addRoom(db, input);
  }

  @Patch(':id')
  @Access(['ADMIN'])
  @Returns(Room)
  change(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(RoomChanges)) input: RoomChanges,
  ) {
    return changeRoom(db, id, input);
  }
}
