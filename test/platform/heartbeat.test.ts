import { describe, expect, it } from 'vitest';
import { Heartbeat } from '../../src/platform/heartbeat.js';

const time = (text: string) => new Date(`2026-12-29T${text}:00+07:00`);

describe('Heartbeat', () => {
  it('counts from the first beat, and from now before it', () => {
    const heartbeat = new Heartbeat();
    expect(heartbeat.runningSince(time('09:00'))).toEqual(time('09:00'));
    heartbeat.beat(time('09:00'));
    heartbeat.beat(time('09:02'));
    expect(heartbeat.runningSince(time('09:04'))).toEqual(time('09:00'));
  });

  it('BR-27 starts again after more than two minutes, even before the next beat', () => {
    const heartbeat = new Heartbeat();
    heartbeat.beat(time('09:00'));
    expect(heartbeat.runningSince(time('09:03'))).toEqual(time('09:03'));
    heartbeat.beat(time('09:10'));
    expect(heartbeat.runningSince(time('09:11'))).toEqual(time('09:10'));
  });

  it('is late after three minutes, only once it is expected', () => {
    const heartbeat = new Heartbeat();
    expect(heartbeat.isLate(time('09:00'))).toBe(false);
    heartbeat.expectFrom(time('09:00'));
    expect(heartbeat.isLate(time('09:02'))).toBe(false);
    expect(heartbeat.isLate(time('09:03'))).toBe(true);
    heartbeat.beat(time('09:04'));
    expect(heartbeat.isLate(time('09:06'))).toBe(false);
  });
});
