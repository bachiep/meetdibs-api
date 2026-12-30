import tseslint from 'typescript-eslint';

/** The other modules each module may use, so that no two ever need each other. */
const moduleUses = {
  platform: [],
  identity: ['platform'],
  catalog: ['identity', 'platform'],
  booking: ['catalog', 'identity', 'platform'],
};

const forbidden = (name, allowed) =>
  ['app', 'main', 'cli', 'seed', ...Object.keys(moduleUses)]
    .filter((other) => other !== name && !allowed.includes(other))
    .join('|');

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
  ...Object.entries(moduleUses).map(([name, allowed]) => ({
    files: [`src/${name}/**`],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: `^(\\.\\./)+(${forbidden(name, allowed)})(/|\\.js$)`,
              message: 'See moduleUses in eslint.config.js for what this module may use.',
            },
            ...(name === 'platform' || name === 'identity'
              ? []
              : [
                  {
                    regex: '/database/(platform-database|company-databases)\\.js$',
                    message: 'Take the database of the company with @CompanyDb().',
                  },
                ]),
          ],
        },
      ],
    },
  })),
);
