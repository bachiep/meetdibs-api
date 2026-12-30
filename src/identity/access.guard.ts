import {
  createParamDecorator,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { z } from 'zod';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import { CompanyDatabases } from '../platform/database/company-databases.js';
import type { Database } from '../platform/database/database.js';
import { PlatformDatabase } from '../platform/database/platform-database.js';
import { AppError } from '../platform/errors.js';
import { ACCESS, needsCompany, type AccessRule } from '../platform/http/access.js';
import { readSessionCookie } from './session-cookie.js';
import { enterCompany } from './companies.js';
import { findSessionAccount, type CurrentUser } from './sessions.js';

type SignedInRequest = Request & { accountId?: string; user?: CurrentUser; companyDb?: Database };

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Runs before every endpoint. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: Config,
    private readonly companies: CompanyDatabases,
    private readonly platform: PlatformDatabase,
    private readonly clock: Clock,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<SignedInRequest>();
    if (!READ_ONLY.has(request.method) && request.headers.origin !== this.config.webOrigin) {
      throw new AppError('FORBIDDEN', 'Yêu cầu không đến từ trang web MeetDibs.');
    }

    const rule = this.reflector.getAllAndOverride<AccessRule | undefined>(ACCESS, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (rule === 'PUBLIC') return true;

    const token = readSessionCookie(request, this.config);
    const accountId = token && (await findSessionAccount(this.platform, token, this.clock.now()));
    if (!accountId) {
      throw new AppError('UNAUTHENTICATED', 'Bạn chưa đăng nhập hoặc phiên đã hết hạn.');
    }
    request.accountId = accountId;
    if (!needsCompany(rule)) return true;

    // Never guessed: with two companies open in two tabs, a guess would write into the wrong one.
    const companyId = z.uuid().safeParse(request.headers['company-id']);
    if (!companyId.success) {
      throw new AppError('VALIDATION_FAILED', 'Trang này đã cũ. Vui lòng tải lại trang.', {
        fields: [{ path: 'Company-Id', reason: 'invalid' }],
      });
    }
    const user = await enterCompany(this.platform, accountId, companyId.data);
    request.user = user;
    request.companyDb = this.companies.open(companyId.data);
    const allowed = rule === 'SIGNED_IN' || (rule ?? []).some((role) => user.roles.includes(role));
    if (!allowed) throw new AppError('FORBIDDEN', 'Bạn không có quyền làm việc này.');
    return true;
  }
}

/** Reads what the guard left on the request; missing means the endpoint declared the wrong access. */
const fromGuard = <K extends 'accountId' | 'user' | 'companyDb'>(key: K) =>
  createParamDecorator((_: unknown, context: ExecutionContext) => {
    const value = context.switchToHttp().getRequest<SignedInRequest>()[key];
    if (!value) throw new Error(`${key} is not available with the declared @Access`);
    return value;
  });

/** The id of the signed-in account. For every endpoint that is not public. */
export const SignedInAccount = fromGuard('accountId');
/** The signed-in person in the company of the request. */
export const SignedInUser = fromGuard('user');
/** The data of that company and of no other. */
export const CompanyDb = fromGuard('companyDb');
