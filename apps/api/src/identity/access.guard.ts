import {
  createParamDecorator,
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import { Database } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';
import { ACCESS, type AccessRule } from '../platform/http/access.js';
import { readSessionCookie } from './session-cookie.js';
import { findSessionUser, type CurrentUser } from './sessions.js';

type SignedInRequest = Request & { user?: CurrentUser };

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Runs before every endpoint. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: Config,
    private readonly db: Database,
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
    const user = token && (await findSessionUser(this.db, token, this.clock.now()));
    if (!user) throw new AppError('UNAUTHENTICATED', 'Bạn chưa đăng nhập hoặc phiên đã hết hạn.');
    request.user = user;
    const allowed = rule === 'SIGNED_IN' || (rule ?? []).some((role) => user.roles.includes(role));
    if (!allowed) throw new AppError('FORBIDDEN', 'Bạn không có quyền làm việc này.');
    return true;
  }
}

/** The signed-in person. Only for endpoints that are not public. */
export const SignedInUser = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const { user } = context.switchToHttp().getRequest<SignedInRequest>();
  if (!user) throw new Error('SignedInUser used on a public endpoint');
  return user;
});
