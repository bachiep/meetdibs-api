import tseslint from 'typescript-eslint';

/** The other modules each module may use, so that no two ever need each other. */
const moduleUses = {
  platform: [],
  notification: ['platform'],
  identity: ['notification', 'platform'],
  catalog: ['identity', 'platform'],
  booking: ['catalog', 'identity', 'notification', 'platform'],
};

const forbidden = (name, allowed) =>
  ['app', 'main', 'cli', 'seed', ...Object.keys(moduleUses)]
    .filter((other) => other !== name && !allowed.includes(other))
    .join('|');

const restrictImports = (files, name, allowed, needsCompany) => ({
  files: [files],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            regex: `^(\\.\\./)+(${forbidden(name, allowed)})(/|\\.js$)`,
            message: 'See moduleUses in eslint.config.js for what this module may use.',
          },
          ...(needsCompany
            ? [
                {
                  regex: '/database/(platform-database|company-databases)\\.js$',
                  message: 'Take the database of the company with @CompanyDb().',
                },
              ]
            : []),
        ],
      },
    ],
  },
});

const banned = (selector, message) => ({ selector, message });
/** A second place that writes these, or reads the time, is where the rules between them get lost. */
const oneClock = banned(
  "NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.object.name='Date'][callee.property.name='now']",
  'Take the time from Clock, so that one request sees one time and tests can set it.',
);
const bookingWrites = banned(
  'CallExpression[callee.property.name=/^(insertInto|updateTable|deleteFrom)$/][arguments.0.value=/^(meetings|meeting_participants|room_bookings|equipment_bookings)$/]',
  'Only src/booking changes meetings and what they hold: they must change together.',
);

export default tseslint.config(
  { ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**', 'docs-local/**'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      // Nest needs value imports for constructor injection, so do not force "import type" there.
      '@typescript-eslint/consistent-type-imports': 'off',
    },
  },
  { files: ['src/**'], rules: { 'no-restricted-syntax': ['error', oneClock, bookingWrites] } },
  { files: ['src/booking/**'], rules: { 'no-restricted-syntax': ['error', oneClock] } },
  {
    files: ['src/seed/**', 'src/cli/**', 'src/platform/clock.ts'],
    rules: { 'no-restricted-syntax': 'off' },
  },
  ...Object.entries(moduleUses).map(([name, allowed]) =>
    restrictImports(`src/${name}/**`, name, allowed, !['platform', 'identity'].includes(name)),
  ),
  // A job works for every company, so there is no request to take one from.
  ...['booking', 'notification'].map((name) =>
    restrictImports(`src/${name}/*-job.ts`, name, moduleUses[name], false),
  ),
);
