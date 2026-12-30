import { Kysely } from 'kysely';
import type { DB } from './schema.js';

/**
 * Accounts, sessions and the list of companies, as the `meetdibs_platform` account sees them.
 * Only for `identity` and jobs; it cannot read rooms, meetings or bookings.
 */
export abstract class PlatformDatabase extends Kysely<DB> {}
