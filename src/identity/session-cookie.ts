import type { CookieOptions, Request, Response } from 'express';
import type { Config } from '../platform/config.js';
import { SESSION_LIFETIME_MS } from './sessions.js';

// The __Host- prefix makes browsers refuse the cookie unless it is Secure and bound to this host.
const nameFor = (config: Config) => (config.secureCookies ? '__Host-session' : 'session');
const optionsFor = (config: Config): CookieOptions => ({
  httpOnly: true,
  secure: config.secureCookies,
  sameSite: 'lax',
  path: '/',
});

export function readSessionCookie(request: Request, config: Config): string | undefined {
  const value = (request.cookies as Record<string, unknown>)[nameFor(config)];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

export function setSessionCookie(response: Response, config: Config, token: string) {
  response.cookie(nameFor(config), token, { ...optionsFor(config), maxAge: SESSION_LIFETIME_MS });
}

export function clearSessionCookie(response: Response, config: Config) {
  response.clearCookie(nameFor(config), optionsFor(config));
}
