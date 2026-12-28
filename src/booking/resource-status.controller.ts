import { Body, Controller, Get, Param, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Device } from '../catalog/equipment.js';
import { Room } from '../catalog/rooms.js';
import { SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Clock } from '../platform/clock.js';
import { Database } from '../platform/database/database.js';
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
import { UpcomingBookings, UpcomingQuery } from './upcoming.js';

/** Here and not in the catalog, because every change has to look at the schedule first. */
@Controller()
@Access(['ADMIN'])
export class ResourceStatusController {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  @Get('rooms/:id/upcoming-bookings')
  @Returns(UpcomingBookings)
  roomBookings(
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Query(new ZodPipe(UpcomingQuery)) query: UpcomingQuery,
  ) {
    return affectedByRoom(this.db, this.clock.now(), id, query);
  }

  @Put('rooms/:id/status')
  @Returns(Room)
  roomStatus(
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewStatus)) input: NewStatus,
    @SignedInUser() user: CurrentUser,
  ) {
    return setRoomStatus(this.db, this.clock.now(), user.id, id, input);
  }

  @Get('equipment/:id/upcoming-bookings')
  @Returns(UpcomingBookings)
  deviceBookings(@Param('id', new ZodPipe(z.uuid())) id: string) {
    return affectedByDevice(this.db, this.clock.now(), id);
  }

  @Put('equipment/:id/status')
  @Returns(Device)
  deviceStatus(
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewStatus)) input: NewStatus,
    @SignedInUser() user: CurrentUser,
  ) {
    return setDeviceStatus(this.db, this.clock.now(), user.id, id, input);
  }

  @Put('equipment/:id/room')
  @Returns(Device)
  deviceRoom(
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(NewDeviceRoom)) input: NewDeviceRoom,
  ) {
    return setDeviceRoom(this.db, this.clock.now(), id, input);
  }
}
