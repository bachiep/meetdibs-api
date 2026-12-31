interface Limits {
  max: number;
  windowMs: number;
  /** Oldest keys are dropped beyond this, so that made-up keys cannot fill the memory. */
  maxKeys: number;
}

/** Counts attempts per key in memory. Restarting the API forgets them. */
export class AttemptLimiter {
  private readonly attempts = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly limits: Limits) {}

  get size() {
    return this.attempts.size;
  }

  /** Counts one attempt. Returns 0 when it may go ahead, otherwise the milliseconds to wait. */
  take(key: string, now: number): number {
    const current = this.attempts.get(key);
    if (current && current.resetAt > now) {
      if (current.count >= this.limits.max) return current.resetAt - now;
      current.count += 1;
      return 0;
    }
    this.attempts.delete(key);
    if (this.attempts.size >= this.limits.maxKeys) {
      const oldest = this.attempts.keys().next();
      if (!oldest.done) this.attempts.delete(oldest.value);
    }
    this.attempts.set(key, { count: 1, resetAt: now + this.limits.windowMs });
    return 0;
  }

  /** Takes back one attempt that turned out to be fine, and leaves the others counted. */
  giveBack(key: string) {
    const current = this.attempts.get(key);
    if (current) current.count -= 1;
  }

  clear(key: string) {
    this.attempts.delete(key);
  }
}
