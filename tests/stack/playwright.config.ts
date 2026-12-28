import { defineConfig, devices } from '@playwright/test';
import { appUrl } from './provider';

export default defineConfig({
  testMatch: 'deployment.spec.ts',
  forbidOnly: true,
  workers: 1,
  timeout: 90_000,
  reporter: 'json',
  outputDir: '../../test-results/stack',
  preserveOutput: 'never',
  use: { ...devices['Desktop Chrome'], baseURL: appUrl },
  webServer: {
    cwd: process.cwd(),
    command: 'node --import tsx --import ./tests/stack/preload.ts ' +
      'node_modules/next/dist/bin/next start -H 127.0.0.1 -p 31731',
    url: appUrl + '/login',
    reuseExistingServer: false,
  },
});
