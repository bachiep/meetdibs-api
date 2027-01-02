import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import { CompanyDatabases } from '../platform/database/company-databases.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { SignedInAccount } from './access.guard.js';
import { joinWithAccount } from './accept-invitation.js';
import { listMyCompanies, MyCompanies } from './companies.js';
import { NewPassword } from './password-rules.js';
import { PasswordService } from './password.service.js';
import { readSessionCookie } from './session-cookie.js';

const ChangeInput = z.strictObject({
  currentPassword: z.string().min(1).max(256),
  newPassword: NewPassword,
});
const AcceptInput = z.strictObject({
  token: z.string().min(1).max(100),
  privacyVersion: z.string().max(40).optional(),
});

/** What belongs to the person, whichever company they work for. */
@Controller('me')
@Access('ACCOUNT')
export class MeController {
  constructor(
    private readonly platform: PlatformDatabase,
    private readonly companiesDb: CompanyDatabases,
    private readonly passwords: PasswordService,
    private readonly config: Config,
    private readonly clock: Clock,
  ) {}

  @Get('companies')
  @Returns(MyCompanies)
  companies(@SignedInAccount() accountId: string) {
    return listMyCompanies(this.platform, accountId);
  }

  @Post('accept-invitation')
  @HttpCode(200)
  @Returns(MyCompanies)
  acceptInvitation(
    @SignedInAccount() accountId: string,
    @Body(new ZodPipe(AcceptInput)) input: z.infer<typeof AcceptInput>,
  ) {
    return joinWithAccount(this.platform, this.companiesDb, this.clock.now(), accountId, input);
  }

  /** Signs out everywhere else. */
  @Post('change-password')
  @HttpCode(204)
  async changePassword(
    @SignedInAccount() accountId: string,
    @Body(new ZodPipe(ChangeInput)) input: z.infer<typeof ChangeInput>,
    @Req() request: Request,
  ) {
    const session = readSessionCookie(request, this.config)!;
    await this.passwords.change(accountId, session, input.currentPassword, input.newPassword);
  }
}
