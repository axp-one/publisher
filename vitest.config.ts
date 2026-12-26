import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Cloudflare's local tool asks Cloudflare where this computer is, and may report how it is used. With these it contacts nobody.
    env: { CLOUDFLARE_CF_FETCH_ENABLED: 'false', WRANGLER_SEND_METRICS: 'false' },
    include: ['tests/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 60_000,
    expect: { poll: { timeout: 10_000 } }, // one second, as vitest has it, is too little on a busy computer
  },
});
