import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { Config } from '../platform/config.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { SignedInAccount } from './access.guard.js';
import { listMyCompanies, MyCompanies } from './companies.js';
import { NewPassword } from './password-rules.js';
import { PasswordService } from './password.service.js';
import { readSessionCookie } from './session-cookie.js';

const ChangeInput = z.strictObject({
  currentPassword: z.string().min(1).max(256),
  newPassword: NewPassword,
});

/** What belongs to the person, whichever company they work for. */
@Controller('me')
@Access('ACCOUNT')
export class MeController {
  constructor(
    private readonly platform: PlatformDatabase,
    private readonly passwords: PasswordService,
    private readonly config: Config,
  ) {}

  @Get('companies')
  @Returns(MyCompanies)
  companies(@SignedInAccount() accountId: string) {
    return listMyCompanies(this.platform, accountId);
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
