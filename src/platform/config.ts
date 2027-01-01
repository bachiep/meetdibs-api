import { z } from 'zod';

const Env = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']),
    API_PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
    APP_URL: z.url({ protocol: /^https?$/ }),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    PLATFORM_DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    // Set only when Nginx is in front: the client address is then read from the header Nginx sets.
    BEHIND_PROXY: z.stringbool().default(false),
    BOOKING_DAYS_AHEAD: z.coerce.number().int().min(1).default(90),
    BOOKING_MAX_UPCOMING: z.coerce.number().int().min(1).default(30),
    CHECKIN_OPEN_BEFORE_MINUTES: z.coerce.number().int().min(0).max(60).default(10),
    CHECKIN_GRACE_MINUTES: z.coerce.number().int().min(1).max(60).default(15),
    RUN_JOBS: z.stringbool().default(true),
    // Both or neither. Without them nothing is sent. An empty line in .env counts as not set.
    SMTP_URL: z
      .literal('')
      .or(z.url({ protocol: /^smtps?$/ }))
      .default(''),
    MAIL_FROM: z.literal('').or(z.email()).default(''),
  })
  .refine((env) => !env.SMTP_URL === !env.MAIL_FROM, { path: ['MAIL_FROM'] })
  .refine((env) => env.NODE_ENV !== 'production' || env.APP_URL.startsWith('https:'), {
    path: ['APP_URL'],
  });

export interface MailSettings {
  /** With the user name and password of the mail service. */
  url: string;
  from: string;
  /** Never hand over the password or an email in the clear. */
  requireTls: boolean;
}

/** Everything the app reads from its environment. Used as the injection token as well. */
export abstract class Config {
  abstract readonly port: number;
  abstract readonly webOrigin: string;
  abstract readonly secureCookies: boolean;
  /** The account that sees one company at a time. */
  abstract readonly databaseUrl: string;
  /** The account that signs people in and opens companies. */
  abstract readonly platformDatabaseUrl: string;
  abstract readonly behindProxy: boolean;
  /** How many days ahead a meeting may start. */
  abstract readonly bookingDaysAhead: number;
  /** How many coming meetings one organizer may have. */
  abstract readonly bookingMaxUpcoming: number;
  /** How long before the start a room can be checked in to. */
  abstract readonly checkInOpensMinutes: number;
  /** How long after the start it is kept for people who have not come. */
  abstract readonly checkInGraceMinutes: number;
  /** Whether this instance gives rooms back and sends emails by itself. */
  abstract readonly runJobs: boolean;
  /** Missing when no mail service is set up. */
  abstract readonly mail?: MailSettings;
}

export function loadConfig(source: Record<string, string | undefined>): Config {
  const parsed = Env.safeParse(source);
  if (!parsed.success) {
    // Names only: a wrong value may be a password pasted in the wrong place.
    const names = new Set(parsed.error.issues.map((issue) => String(issue.path[0])));
    throw new Error(`Missing or invalid environment variables: ${[...names].sort().join(', ')}`);
  }
  const env = parsed.data;
  const web = new URL(env.APP_URL);
  return {
    port: env.API_PORT,
    webOrigin: web.origin,
    secureCookies: web.protocol === 'https:',
    databaseUrl: env.DATABASE_URL,
    platformDatabaseUrl: env.PLATFORM_DATABASE_URL,
    behindProxy: env.BEHIND_PROXY,
    bookingDaysAhead: env.BOOKING_DAYS_AHEAD,
    bookingMaxUpcoming: env.BOOKING_MAX_UPCOMING,
    checkInOpensMinutes: env.CHECKIN_OPEN_BEFORE_MINUTES,
    checkInGraceMinutes: env.CHECKIN_GRACE_MINUTES,
    runJobs: env.RUN_JOBS,
    ...(env.SMTP_URL && {
      mail: {
        url: env.SMTP_URL,
        from: env.MAIL_FROM,
        requireTls: env.NODE_ENV === 'production',
      },
    }),
  };
}
