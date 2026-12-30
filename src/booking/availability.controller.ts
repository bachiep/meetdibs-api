import { Controller, Get, Query } from '@nestjs/common';
import { CompanyDb, SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import type { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { Availability, AvailabilityQuery, findRooms } from './availability.js';
import {
  EquipmentAvailability,
  EquipmentAvailabilityQuery,
  findEquipment,
} from './equipment-availability.js';
import { readRoomSchedule, RoomSchedule, RoomScheduleQuery } from './room-schedule.js';

@Controller()
@Access('SIGNED_IN')
export class AvailabilityController {
  constructor(
    private readonly config: Config,
    private readonly clock: Clock,
  ) {}

  @Get('rooms/availability')
  @Returns(Availability)
  find(
    @CompanyDb() db: Database,
    @Query(new ZodPipe(AvailabilityQuery)) query: AvailabilityQuery,
    @SignedInUser() user: CurrentUser,
  ) {
    return findRooms(db, this.config.bookingDaysAhead, this.clock.now(), user, query);
  }

  @Get('rooms/schedule')
  @Returns(RoomSchedule)
  schedule(
    @CompanyDb() db: Database,
    @Query(new ZodPipe(RoomScheduleQuery)) query: RoomScheduleQuery,
    @SignedInUser() user: CurrentUser,
  ) {
    return readRoomSchedule(db, user, query);
  }

  @Get('equipment/availability')
  @Returns(EquipmentAvailability)
  findEquipment(
    @CompanyDb() db: Database,
    @Query(new ZodPipe(EquipmentAvailabilityQuery)) query: EquipmentAvailabilityQuery,
    @SignedInUser() user: CurrentUser,
  ) {
    return findEquipment(db, this.config.bookingDaysAhead, this.clock.now(), user, query);
  }
}
