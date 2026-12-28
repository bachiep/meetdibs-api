import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

export default defineConfig(({ mode }) => ({
  // Vitest's own transform drops decorator metadata, which Nest needs for injection.
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: [mode === 'bench' ? 'bench/**/*.ts' : 'test/**/*.test.ts'],
    globalSetup: ['test/support/global-setup.ts'],
  },
}));
