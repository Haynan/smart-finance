import { defineConfig, devices } from '@playwright/test';
import { randomBytes } from 'node:crypto';

// Evita snapshots textuais automáticos de telas que exibem QR/segredo TOTP.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';

const syncSecrets: Record<string, string> = {};
const inherited = process.env.SMART_FINANCE_E2E_SYNC_SECRETS === '1';
for (const name of ['PLUGGY_A_WEBHOOK_SECRET', 'PLUGGY_B_WEBHOOK_SECRET', 'CRON_SECRET']) {
  // Workers herdam os mesmos segredos temporários do runner, sem persistência em arquivo.
  if (!inherited) process.env[name] = randomBytes(32).toString('hex');
  const value = process.env[name];
  if (!value) throw new Error('Segredos temporários da jornada de sincronização indisponíveis.');
  syncSecrets[name] = value;
}
process.env.SMART_FINANCE_E2E_SYNC_SECRETS = '1';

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
    command: 'pnpm start',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: false,
    env: {
      APP_ENV: 'test',
      APP_BASE_URL: 'http://127.0.0.1:3000',
      PLUGGY_MODE: 'mock',
      NEXT_TELEMETRY_DISABLED: '1',
      ...syncSecrets,
    },
  },
});
