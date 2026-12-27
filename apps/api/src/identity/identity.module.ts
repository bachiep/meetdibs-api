import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AccessGuard } from './access.guard.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { UsersController } from './users.controller.js';
import { SessionCleanup } from './session-cleanup.js';

@Module({
  controllers: [AuthController, UsersController],
  providers: [AuthService, SessionCleanup, { provide: APP_GUARD, useClass: AccessGuard }],
})
export class IdentityModule {}
