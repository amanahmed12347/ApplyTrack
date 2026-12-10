import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: './frontend/test',
  use: { baseURL: 'http://localhost:5174' },
  workers: 1,
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], channel: 'msedge' } },
    { name: 'mobile', use: { ...devices['Pixel 7'], viewport: { width: 360, height: 800 }, channel: 'msedge' } },
  ],
  webServer: {
    command: 'node --env-file=.env scripts/browser-test-server.js',
    url: 'http://localhost:5174/api/v1/health/ready',
    timeout: 120_000,
    reuseExistingServer: false,
  },
})
