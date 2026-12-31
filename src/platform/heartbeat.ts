const MINUTE = 60_000;
/** Longer without a run means the system was down in between. */
const LONGEST_GAP = 2 * MINUTE;
const LATE_AFTER = 3 * MINUTE;

/** Told each time the job that needs an unbroken run has finished one. */
export class Heartbeat {
  private last: Date | undefined;
  private since: Date | undefined;
  private expectedFrom: Date | undefined;

  beat(now: Date) {
    this.since = this.runningSince(now);
    this.last = now;
  }

  /** From here on, no beat for three minutes means that the job is stuck. */
  expectFrom(now: Date) {
    this.expectedFrom = now;
  }

  /** When the run that is still unbroken at this time began: only now, after a gap. */
  runningSince(now: Date) {
    if (!this.last || !this.since) return now;
    const gap = now.getTime() - this.last.getTime();
    return gap > LONGEST_GAP ? now : this.since;
  }

  isLate(now: Date) {
    if (!this.expectedFrom) return false;
    return now.getTime() - (this.last ?? this.expectedFrom).getTime() >= LATE_AFTER;
  }
}
