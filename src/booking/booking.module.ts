import { Module } from '@nestjs/common';
import { AvailabilityController } from './availability.controller.js';
import { BookingLetters } from './booking-letters.js';
import { CheckInController } from './check-in.controller.js';
import { CancelReasonsController, MeetingsController } from './meetings.controller.js';
import { Moments } from './moment.js';
import { ResourceStatusController } from './resource-status.controller.js';
import { RoomReleaseJob } from './room-release-job.js';

@Module({
  controllers: [
    AvailabilityController,
    CancelReasonsController,
    CheckInController,
    MeetingsController,
    ResourceStatusController,
  ],
  providers: [BookingLetters, Moments, RoomReleaseJob],
})
export class BookingModule {}
