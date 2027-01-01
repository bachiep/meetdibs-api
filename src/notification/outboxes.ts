import type { Database } from '../platform/database/database.js';
import type { Outcome } from './deliver.js';
import type { Mailer } from './mailer.js';

/** Emails of a company that wait somewhere else than in `notifications`. */
export interface Outbox {
  sendNext(db: Database, mailer: Mailer, now: Date): Promise<Outcome>;
  /** What to do with those that wait when there is no mail service. */
  drop(db: Database, now: Date): Promise<void>;
}

export class Outboxes {
  readonly all: Outbox[] = [];

  add(outbox: Outbox) {
    this.all.push(outbox);
  }
}
