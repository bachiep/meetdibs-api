import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Config } from '../platform/config.js';
import { Database } from '../platform/database/database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { SignedInUser } from './access.guard.js';
import { AuthService } from './auth.service.js';
import { clearSessionCookie, readSessionCookie, setSessionCookie } from './session-cookie.js';
import { deleteSession, deleteUserSessions, CurrentUser } from './sessions.js';

const LoginInput = z.strictObject({
  email: z.string().trim().toLowerCase().min(1).max(254),
  password: z.string().min(1).max(256),
});

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly config: Config,
    private readonly db: Database,
  ) {}

  @Post('login')
  @HttpCode(200)
  @Access('PUBLIC')
  @Returns(CurrentUser)
  async login(
    @Body(new ZodPipe(LoginInput)) input: z.infer<typeof LoginInput>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CurrentUser> {
    const { token, user } = await this.auth.login(input.email, input.password, request.ip ?? '');
    setSessionCookie(response, this.config, token);
    return user;
  }

  /** Public, so that signing out also works when the session has already ended. */
  @Post('logout')
  @HttpCode(204)
  @Access('PUBLIC')
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = readSessionCookie(request, this.config);
    if (token) await deleteSession(this.db, token);
    clearSessionCookie(response, this.config);
  }

  @Post('logout-all')
  @HttpCode(204)
  @Access('SIGNED_IN')
  async logoutAll(
    @SignedInUser() user: CurrentUser,
    @Res({ passthrough: true }) response: Response,
  ) {
    await deleteUserSessions(this.db, user.id);
    clearSessionCookie(response, this.config);
  }

  @Get('me')
  @Access('SIGNED_IN')
  @Returns(CurrentUser)
  me(@SignedInUser() user: CurrentUser): CurrentUser {
    return user;
  }
}
