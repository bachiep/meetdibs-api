import { Module } from '@nestjs/common';
import { AvailabilityController } from './availability.controller.js';
import { CancelReasonsController, MeetingsController } from './meetings.controller.js';
import { ResourceStatusController } from './resource-status.controller.js';

@Module({
  controllers: [
    AvailabilityController,
    CancelReasonsController,
    MeetingsController,
    ResourceStatusController,
  ],
})
export class BookingModule {}
