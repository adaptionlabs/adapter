import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/cli.ts'],
  format: ['esm'],
  target: 'node22',
  platform: 'node',
  clean: true,
  sourcemap: true,
  external: ['node:sqlite'],
  banner: {
    js: '#!/usr/bin/env node',
  },
});
