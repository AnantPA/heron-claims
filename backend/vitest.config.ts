import { defineConfig } from 'vitest/config';

// The test suite runs against its own database (heron_test in Compose).
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
if (process.env.TEST_REDIS_URL) process.env.REDIS_URL = process.env.TEST_REDIS_URL;
// The webhook tests post to a receiver on 127.0.0.1, a private address only allowed when listed.
process.env.WEBHOOK_ALLOWED_HOSTS = '127.0.0.1';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 60000,
    // Integration tests share one database, so files run one at a time.
    fileParallelism: false,
    globalSetup: ['test/globalSetup.ts'],
  },
});
