import { defineConfig } from '@playwright/test'

const port = Number(process.env.E2E_PORT ?? 3011)

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${port}`,
    channel: 'msedge',
    trace: 'retain-on-failure'
  },
  webServer: {
    command: `npx nuxt dev --port ${port}`,
    env: { NUXT_APP_ORIGINS: `http://localhost:${port}`, NUXT_IGNORE_LOCK: '1' },
    url: `http://localhost:${port}/login`,
    reuseExistingServer: true,
    timeout: 180_000
  }
})
