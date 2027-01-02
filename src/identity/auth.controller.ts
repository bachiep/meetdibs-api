import { Body, Controller, Get, HttpCode, Patch, Post, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Config } from '../platform/config.js';
import { Clock } from '../platform/clock.js';
import type { Database } from '../platform/database/database.js';
import { CompanyDatabases } from '../platform/database/company-databases.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { Access } from '../platform/http/access.js';
import { Returns } from '../platform/http/openapi.js';
import { ZodPipe } from '../platform/http/zod.pipe.js';
import { CompanyDb, SignedInAccount, SignedInUser } from './access.guard.js';
import { InvitationView, joinAsNewPerson, viewInvitation } from './accept-invitation.js';
import { AuthService } from './auth.service.js';
import { MyCompanies } from './companies.js';
import { NewPassword } from './password-rules.js';
import { PasswordService } from './password.service.js';
import { clearSessionCookie, readSessionCookie, setSessionCookie } from './session-cookie.js';
import { deleteSession, deleteAccountSessions, CurrentUser } from './sessions.js';
import { changePerson, FullName } from './users.js';

const Email = z.string().trim().toLowerCase().min(1).max(254);
const LoginInput = z.strictObject({
  email: Email,
  password: z.string().min(1).max(256),
});
const ForgotInput = z.strictObject({ email: Email });
const ResetInput = z.strictObject({ token: z.string().min(1).max(100), password: NewPassword });
const Token = z.string().min(1).max(100);
const ViewInput = z.strictObject({ token: Token });
const JoinInput = z.strictObject({
  token: Token,
  fullName: FullName,
  password: NewPassword,
  privacyVersion: z.string().max(40).optional(),
});
const NameInput = z.strictObject({ fullName: FullName });

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passwords: PasswordService,
    private readonly config: Config,
    private readonly platform: PlatformDatabase,
    private readonly companiesDb: CompanyDatabases,
    private readonly clock: Clock,
  ) {}

  @Post('login')
  @HttpCode(200)
  @Access('PUBLIC')
  @Returns(MyCompanies)
  async login(
    @Body(new ZodPipe(LoginInput)) input: z.infer<typeof LoginInput>,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MyCompanies> {
    const { token, companies } = await this.auth.login(
      input.email,
      input.password,
      request.ip ?? '',
    );
    setSessionCookie(response, this.config, token);
    return companies;
  }

  /** The same answer whether or not the email has an account. */
  @Post('forgot-password')
  @HttpCode(204)
  @Access('PUBLIC')
  forgotPassword(
    @Body(new ZodPipe(ForgotInput)) { email }: z.infer<typeof ForgotInput>,
    @Req() request: Request,
  ) {
    this.passwords.askForLink(email, request.ip ?? '');
  }

  @Post('reset-password')
  @HttpCode(204)
  @Access('PUBLIC')
  async resetPassword(
    @Body(new ZodPipe(ResetInput)) { token, password }: z.infer<typeof ResetInput>,
  ) {
    await this.passwords.reset(token, password);
  }

  /** What the page shows before anything is accepted. Not a GET: the token would be in the address. */
  @Post('invitation')
  @HttpCode(200)
  @Access('PUBLIC')
  @Returns(InvitationView)
  invitation(@Body(new ZodPipe(ViewInput)) { token }: z.infer<typeof ViewInput>) {
    return viewInvitation(this.platform, this.clock.now(), token);
  }

  @Post('accept-invitation')
  @HttpCode(200)
  @Access('PUBLIC')
  @Returns(MyCompanies)
  async acceptInvitation(
    @Body(new ZodPipe(JoinInput)) input: z.infer<typeof JoinInput>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<MyCompanies> {
    const { token, companies } = await joinAsNewPerson(
      this.platform,
      this.companiesDb,
      this.clock.now(),
      input,
    );
    setSessionCookie(response, this.config, token);
    return companies;
  }

  /** Public, so that signing out also works when the session has already ended. */
  @Post('logout')
  @HttpCode(204)
  @Access('PUBLIC')
  async logout(@Req() request: Request, @Res({ passthrough: true }) response: Response) {
    const token = readSessionCookie(request, this.config);
    if (token) await deleteSession(this.platform, token);
    clearSessionCookie(response, this.config);
  }

  @Post('logout-all')
  @HttpCode(204)
  @Access('ACCOUNT')
  async logoutAll(
    @SignedInAccount() accountId: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    await deleteAccountSessions(this.platform, accountId);
    clearSessionCookie(response, this.config);
  }

  @Get('me')
  @Access('SIGNED_IN')
  @Returns(CurrentUser)
  me(@SignedInUser() user: CurrentUser): CurrentUser {
    return user;
  }

  /** In this company only: each one has its own name for them. */
  @Patch('me')
  @Access('SIGNED_IN')
  @Returns(CurrentUser)
  async rename(
    @CompanyDb() db: Database,
    @SignedInUser() user: CurrentUser,
    @Body(new ZodPipe(NameInput)) { fullName }: z.infer<typeof NameInput>,
  ): Promise<CurrentUser> {
    await changePerson(db, this.clock.now(), user.id, { fullName });
    return { ...user, fullName };
  }
}
