import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  reporter: [['list']],
  timeout: 60_000,
  retries: 0,
  use: {
    baseURL: 'http://localhost:3002',
    headless: true,
    channel: 'chrome',
  },
  webServer: {
    command: 'node dist/server/server/src/index.js',
    url: 'http://localhost:3002/api/health',
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      NODE_ENV: 'production',
      RELIEFSWARM_DB_PATH: './data/e2e-test.db',
      RELIEFSWARM_MOCK_EXTERNAL: '1',
      PORT: '3002',
    },
  },
});
