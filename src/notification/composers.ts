import type { Queryable } from '../platform/database/database.js';
import type { Letter } from './letter.js';

export interface Notice {
  id: string;
  companyId: string;
  userId: string;
  meetingId: string | null;
  type: string;
  payload: unknown;
}

export interface AccountNotice {
  id: string;
  accountId: string;
  type: string;
  createdAt: Date;
}

/** Writes the email from what is true now, or answers nothing when there is no news any more. */
export type Compose = (db: Queryable, notice: Notice, now: Date) => Promise<Letter | undefined>;

export type ComposeForAccount = (
  db: Queryable,
  notice: AccountNotice,
  now: Date,
) => Promise<Letter | undefined>;

/** Each module adds the letters for its own notices, so that sending needs to know none of them. */
class Registry<C> {
  private readonly byType = new Map<string, C>();

  add(type: string, compose: C) {
    if (this.byType.has(type)) throw new Error(`Two composers for ${type}`);
    this.byType.set(type, compose);
  }

  get(type: string): C {
    const compose = this.byType.get(type);
    if (!compose) throw new Error(`No composer for ${type}`);
    return compose;
  }
}

export class Composers extends Registry<Compose> {}
export class AccountComposers extends Registry<ComposeForAccount> {}
