import { describe, expect, it } from 'vitest';
import { AttemptLimiter } from '../../src/identity/attempt-limiter.js';

const MINUTE = 60_000;

describe('attempt limiter', () => {
  const limiter = (maxKeys = 100) => new AttemptLimiter({ max: 2, windowMs: 15 * MINUTE, maxKeys });

  it('blocks a key after the limit and says how long to wait', () => {
    const attempts = limiter();
    expect(attempts.take('a', 0)).toBe(0);
    expect(attempts.take('a', MINUTE)).toBe(0);
    expect(attempts.take('a', 5 * MINUTE)).toBe(10 * MINUTE);
    expect(attempts.take('b', 5 * MINUTE)).toBe(0);
    expect(attempts.take('a', 15 * MINUTE)).toBe(0);
  });

  it('forgets a key after success', () => {
    const attempts = limiter();
    attempts.take('a', 0);
    attempts.take('a', 0);
    attempts.clear('a');
    expect(attempts.take('a', 0)).toBe(0);
  });

  it('remembers a bounded number of keys', () => {
    const attempts = limiter(3);
    for (let i = 0; i < 50; i++) attempts.take(`key-${i}`, 0);
    expect(attempts.size).toBe(3);
  });
});
