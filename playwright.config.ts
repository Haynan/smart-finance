import { defineConfig, devices } from '@playwright/test';

// Evita snapshots textuais automáticos de telas que exibem QR/segredo TOTP.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

export default defineConfig({
  testDir: './tests/e2e',
  forbidOnly: Boolean(process.env.CI),
  retries: 0,
  // Jornadas autenticadas compartilham fixtures; concorrência é exercitada nos RPCs.
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: 'http://127.0.0.1:3000', trace: 'off', screenshot: 'off', video: 'off' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: 'pnpm dev',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: !process.env.CI,
    env: { APP_ENV: 'test', PLUGGY_MODE: 'mock', NEXT_TELEMETRY_DISABLED: '1' },
  },
});
