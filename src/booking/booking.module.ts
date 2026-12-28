import { Module } from '@nestjs/common';
import { ResourceStatusController } from './resource-status.controller.js';

@Module({ controllers: [ResourceStatusController] })
export class BookingModule {}
