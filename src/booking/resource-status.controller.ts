import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Device } from '../catalog/equipment.js';
import { Room } from '../catalog/rooms.js';
import { CompanyDb, SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { getPerson } from '../identity/users.js';
import { Clock } from '../platform/clock.js';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import {
  affectedByDevice,
  affectedByRoom,
  NewDeviceRoom,
  NewStatus,
  setDeviceRoom,
  setDeviceStatus,
  setRoomStatus,
} from './resource-status.js';
import { UpcomingBookings, upcomingOrganizedBy, UpcomingQuery } from './upcoming.js';

/** Here and not in the catalog, because every change has to look at the schedule first. */
@Controller()
@Access(['ADMIN'])
export class ResourceStatusController {
  constructor(private readonly clock: Clock) {}

  @Get('rooms/:id/upcoming-bookings')
  @Returns(UpcomingBookings)
  roomBookings(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Query(new ZodPipe(UpcomingQuery)) query: UpcomingQuery,
  ) {
    return affectedByRoom(db, this.clock.now(), id, query);
  }

  /** To show before somebody is locked. Nothing happens to these meetings by itself. */
  @Get('users/:id/upcoming-bookings')
  @Returns(UpcomingBookings)
  async personBookings(@CompanyDb() db: Database, @Param('id', new ZodPipe(z.uuid())) id: string) {
    await getPerson(db, id);
    return upcomingOrganizedBy(db, this.clock.now(), id);
  }

  @Put('rooms/:id/status')
  @Returns(Room)
  roomStatus(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewStatus)) input: NewStatus,
    @SignedInUser() user: CurrentUser,
  ) {
    return setRoomStatus(db, this.clock.now(), user.id, id, input);
  }

  @Get('equipment/:id/upcoming-bookings')
  @Returns(UpcomingBookings)
  deviceBookings(@CompanyDb() db: Database, @Param('id', new ZodPipe(z.uuid())) id: string) {
    return affectedByDevice(db, this.clock.now(), id);
  }

  @Put('equipment/:id/status')
  @Returns(Device)
  deviceStatus(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewStatus)) input: NewStatus,
    @SignedInUser() user: CurrentUser,
  ) {
    return setDeviceStatus(db, this.clock.now(), user.id, id, input);
  }

  @Put('equipment/:id/room')
  @Returns(Device)
  deviceRoom(
    @CompanyDb() db: Database,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewDeviceRoom)) input: NewDeviceRoom,
  ) {
    return setDeviceRoom(db, this.clock.now(), id, input);
  }
}
