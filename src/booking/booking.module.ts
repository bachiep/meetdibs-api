import { Module } from '@nestjs/common';
import { AvailabilityController } from './availability.controller.js';
import { MeetingsController } from './meetings.controller.js';
import { ResourceStatusController } from './resource-status.controller.js';

@Module({ controllers: [AvailabilityController, MeetingsController, ResourceStatusController] })
export class BookingModule {}
