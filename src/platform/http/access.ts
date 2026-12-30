import { SetMetadata } from '@nestjs/common';

export const ROLES = ['ADMIN', 'ORGANIZER', 'PARTICIPANT'] as const;
export type Role = (typeof ROLES)[number];

/**
 * Who may call an endpoint: anyone; whoever has signed in, whichever company they work for; or, in
 * the company named by `Company-Id`, everyone there or only people with one of the roles.
 */
export type AccessRule = 'PUBLIC' | 'ACCOUNT' | 'SIGNED_IN' | readonly Role[];

/** True for endpoints that work inside one company. */
export const needsCompany = (rule: AccessRule | undefined) =>
  rule !== 'PUBLIC' && rule !== 'ACCOUNT';

export const ACCESS = Symbol('access');
/** Required on every endpoint: one that does not say is closed to everyone. */
export const Access = (rule: AccessRule) => SetMetadata(ACCESS, rule);
