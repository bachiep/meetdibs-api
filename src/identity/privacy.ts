import type { Queryable } from '../platform/database/database.js';
import { AppError } from '../platform/errors.js';

/** Of the notice the web app shows. A new text needs a new version here and there. */
export const PRIVACY_VERSION = '2027-01-01';

export async function hasConsented(platform: Queryable, accountId: string): Promise<boolean> {
  const consent = await platform
    .selectFrom('privacy_consents')
    .select('id')
    .where('account_id', '=', accountId)
    .where('version', '=', PRIVACY_VERSION)
    .executeTakeFirst();
  return consent !== undefined;
}

/** Silence, or agreement to an older text, is not agreement. */
export function requireConsent(version: string | undefined) {
  if (version === PRIVACY_VERSION) return;
  throw new AppError('VALIDATION_FAILED', 'Bạn cần đọc và đồng ý thông báo dữ liệu cá nhân.', {
    fields: [{ path: 'privacyVersion', reason: version === undefined ? 'required' : 'outdated' }],
  });
}

export async function recordConsent(platform: Queryable, accountId: string, now: Date) {
  await platform
    .insertInto('privacy_consents')
    .values({ account_id: accountId, version: PRIVACY_VERSION, accepted_at: now })
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}
