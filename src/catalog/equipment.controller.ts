import { Body, Controller, Get, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { SignedInUser } from '../identity/access.guard.js';
import type { CurrentUser } from '../identity/sessions.js';
import { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import {
  addDevice,
  changeDevice,
  changeEquipmentType,
  Device,
  DeviceChanges,
  DeviceList,
  DeviceQuery,
  EquipmentType,
  EquipmentTypeChanges,
  EquipmentTypeList,
  listDevices,
  listEquipmentTypes,
  NewDevice,
} from './equipment.js';

const viewer = (user: CurrentUser) => ({ isAdmin: user.roles.includes('ADMIN') });

@Controller()
@Access('SIGNED_IN')
export class EquipmentController {
  constructor(private readonly db: Database) {}

  @Get('equipment-types')
  @Returns(EquipmentTypeList)
  types(@SignedInUser() user: CurrentUser) {
    return listEquipmentTypes(this.db, viewer(user));
  }

  @Patch('equipment-types/:id')
  @Access(['ADMIN'])
  @Returns(EquipmentType)
  changeType(
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(EquipmentTypeChanges)) input: EquipmentTypeChanges,
  ) {
    return changeEquipmentType(this.db, id, input);
  }

  @Get('equipment')
  @Returns(DeviceList)
  list(@Query(new ZodPipe(DeviceQuery)) query: DeviceQuery, @SignedInUser() user: CurrentUser) {
    return listDevices(this.db, viewer(user), query);
  }

  @Post('equipment')
  @Access(['ADMIN'])
  @Returns(Device)
  add(@Body(new ZodPipe(NewDevice)) input: NewDevice) {
    return addDevice(this.db, input);
  }

  @Patch('equipment/:id')
  @Access(['ADMIN'])
  @Returns(Device)
  change(
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @Body(new ZodPipe(DeviceChanges)) input: DeviceChanges,
  ) {
    return changeDevice(this.db, id, input);
  }
}
