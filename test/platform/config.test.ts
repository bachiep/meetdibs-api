import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/platform/config.js';

const valid = {
  NODE_ENV: 'development',
  APP_URL: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://app:hunter2@127.0.0.1:5433/meetdibs',
  PLATFORM_DATABASE_URL: 'postgresql://platform:hunter2@127.0.0.1:5433/meetdibs',
};

describe('configuration', () => {
  it('fills in the defaults', () => {
    expect(loadConfig(valid)).toMatchObject({
      port: 3000,
      webOrigin: 'http://localhost:5173',
      bookingDaysAhead: 90,
      bookingMaxUpcoming: 30,
    });
  });

  it('names every missing or wrong variable without printing any value', () => {
    const load = () =>
      loadConfig({
        ...valid,
        APP_URL: undefined,
        DATABASE_URL: 'hunter2',
        PLATFORM_DATABASE_URL: undefined,
        API_PORT: 'hunter2',
      });
    expect(load).toThrow(/API_PORT, APP_URL, DATABASE_URL, PLATFORM_DATABASE_URL/);
    expect(load).not.toThrow(/hunter2/);
  });

  it('requires https in production', () => {
    expect(() => loadConfig({ ...valid, NODE_ENV: 'production' })).toThrow(/APP_URL/);
    const config = loadConfig({
      ...valid,
      NODE_ENV: 'production',
      APP_URL: 'https://rooms.example.test/',
    });
    expect(config.webOrigin).toBe('https://rooms.example.test');
  });
});
