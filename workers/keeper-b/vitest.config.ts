import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [cloudflareTest({
    wrangler: { configPath: './wrangler.jsonc' },
    // The Specialist keeper is its own Worker in production; a stand-in lets the runtime start without it.
    miniflare: { bindings: { BELL_TEST_MODE: '1', BELL_ORACLE_MODE: 'push' }, serviceBindings: { SPECIALIST: () => new Response('unavailable in tests', { status: 503 }), CLOSE: () => new Response('unavailable in tests', { status: 503 }) } },
  })],
  test: {
    include: ['test/**/*.test.ts'],
    maxWorkers: 1,
    fileParallelism: false,
  },
});
