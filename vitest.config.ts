import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

const contention = 'test/database/concurrency.test.ts';
// These suites repeatedly race real requests or mail workers against the same rows.
const races = [
  'test/booking/book-meeting.test.ts',
  'test/booking/participants.test.ts',
  'test/notification/meeting-emails.test.ts',
];

export default defineConfig(({ mode }) => ({
  // Vitest's own transform drops decorator metadata, which Nest needs for injection.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    globalSetup: ['test/support/global-setup.ts'],
    ...(mode === 'bench'
      ? { include: ['bench/**/*.ts'] }
      : {
          // Each worker can boot Nest and clone a PostgreSQL database. Docker Desktop
          // shares the Windows host's memory even when it exposes many CPU cores.
          ...(process.platform === 'win32' ? { maxWorkers: 4 } : {}),
          // The contention suite holds 52 PostgreSQL connections. Give it the server to itself.
          projects: [
            {
              extends: true,
              test: {
                name: 'api',
                include: ['test/**/*.test.ts'],
                exclude: [contention, ...races],
              },
            },
            {
              extends: true,
              test: { name: 'races', include: races, sequence: { groupOrder: 1 } },
            },
            {
              extends: true,
              test: { name: 'contention', include: [contention], sequence: { groupOrder: 2 } },
            },
          ],
        }),
  },
}));
