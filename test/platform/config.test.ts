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

  it('needs the mail service and the address together, and encryption in production', () => {
    expect(loadConfig({ ...valid, SMTP_URL: '', MAIL_FROM: '' }).mail).toBeUndefined();
    const mail = { SMTP_URL: 'smtp://user:hunter2@mail.test:587', MAIL_FROM: 'a@example.test' };
    expect(() => loadConfig({ ...valid, SMTP_URL: mail.SMTP_URL })).toThrow(/MAIL_FROM/);
    expect(() => loadConfig({ ...valid, MAIL_FROM: mail.MAIL_FROM })).toThrow(/MAIL_FROM/);
    expect(loadConfig({ ...valid, ...mail }).mail).toMatchObject({ requireTls: false });
    const live = { ...valid, ...mail, NODE_ENV: 'production', APP_URL: 'https://a.test' };
    expect(loadConfig(live).mail).toMatchObject({ requireTls: true });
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
