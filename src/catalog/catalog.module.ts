import { Module } from '@nestjs/common';
import { EquipmentController } from './equipment.controller.js';
import { HouseRulesController } from './house-rules.controller.js';
import { RoomsController } from './rooms.controller.js';

@Module({ controllers: [RoomsController, EquipmentController, HouseRulesController] })
export class CatalogModule {}
