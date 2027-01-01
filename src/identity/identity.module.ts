import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AccessGuard } from './access.guard.js';
import { AccountLetters } from './account-emails.js';
import { AuthController } from './auth.controller.js';
import { AuthService } from './auth.service.js';
import { DepartmentsController } from './departments.controller.js';
import { InvitationEmails } from './invitation-emails.js';
import { InvitationsController } from './invitations.controller.js';
import { MeController } from './me.controller.js';
import { UsersController } from './users.controller.js';
import { PasswordService } from './password.service.js';
import { SessionCleanup } from './session-cleanup.js';

@Module({
  controllers: [
    AuthController,
    DepartmentsController,
    InvitationsController,
    MeController,
    UsersController,
  ],
  providers: [
    AccountLetters,
    AuthService,
    PasswordService,
    SessionCleanup,
    InvitationEmails,
    { provide: APP_GUARD, useClass: AccessGuard },
  ],
})
export class IdentityModule {}
