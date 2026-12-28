import { Module } from '@nestjs/common';
import { EquipmentController } from './equipment.controller.js';
import { RoomsController } from './rooms.controller.js';

@Module({ controllers: [RoomsController, EquipmentController] })
export class CatalogModule {}
