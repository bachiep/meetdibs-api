import { SetMetadata } from '@nestjs/common';

export const ROLES = ['ADMIN', 'ORGANIZER', 'PARTICIPANT'] as const;
export type Role = (typeof ROLES)[number];

/** Who may call an endpoint: anyone, any signed-in person, or a person with one of the roles. */
export type AccessRule = 'PUBLIC' | 'SIGNED_IN' | readonly Role[];

export const ACCESS = Symbol('access');
/** Required on every endpoint: one that does not say is closed to everyone. */
export const Access = (rule: AccessRule) => SetMetadata(ACCESS, rule);
