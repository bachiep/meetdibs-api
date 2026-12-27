import { SetMetadata } from '@nestjs/common';

/** Who may call an endpoint. An endpoint that does not say is closed to everyone. */
export type AccessRule = 'PUBLIC' | 'SIGNED_IN';

export const ACCESS = Symbol('access');
export const Access = (rule: AccessRule) => SetMetadata(ACCESS, rule);
