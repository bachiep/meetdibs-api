import { Module } from '@nestjs/common';
import { AvailabilityController } from './availability.controller.js';
import { ResourceStatusController } from './resource-status.controller.js';

@Module({ controllers: [AvailabilityController, ResourceStatusController] })
export class BookingModule {}
