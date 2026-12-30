import { Injectable } from '@nestjs/common';
import { Clock } from '../platform/clock.js';
import { Config } from '../platform/config.js';
import { Heartbeat } from '../platform/heartbeat.js';

const MINUTE = 60_000;

/** The time of one request or one run of the job, with what decides when a room can be claimed. */
export interface Moment {
  now: Date;
  /** Since when people could check in without a break (BR-27). */
  runningSince: Date;
  /** How long before the start check-in opens, and how long after it closes, in milliseconds. */
  opensBefore: number;
  grace: number;
}

@Injectable()
export class Moments {
  constructor(
    private readonly clock: Clock,
    private readonly config: Config,
    private readonly heartbeat: Heartbeat,
  ) {}

  current(): Moment {
    const now = this.clock.now();
    return {
      now,
      runningSince: this.heartbeat.runningSince(now),
      opensBefore: this.config.checkInOpensMinutes * MINUTE,
      grace: this.config.checkInGraceMinutes * MINUTE,
    };
  }
}
