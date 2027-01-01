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

/** Writes the email from what is true now, or answers nothing when there is no news any more. */
export type Compose = (db: Queryable, notice: Notice, now: Date) => Promise<Letter | undefined>;

/** Each module adds the letters for its own notices, so that sending needs to know none of them. */
export class Composers {
  private readonly byType = new Map<string, Compose>();

  add(type: string, compose: Compose) {
    if (this.byType.has(type)) throw new Error(`Two composers for ${type}`);
    this.byType.set(type, compose);
  }

  get(type: string): Compose {
    const compose = this.byType.get(type);
    if (!compose) throw new Error(`No composer for ${type}`);
    return compose;
  }
}
