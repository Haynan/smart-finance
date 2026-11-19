import { defineConfig } from '@playwright/test';
import base from './playwright.config';

if (
  process.env.SMART_FINANCE_PERFORMANCE_LAB !== '1' ||
  process.env.NEXT_PUBLIC_SUPABASE_URL !== 'http://127.0.0.1:55321'
)
  throw new Error('Arme explicitamente SMART_FINANCE_PERFORMANCE_LAB=1 no laboratório sintético.');

export default defineConfig({
  ...base,
  testDir: './tests/performance',
  workers: 1,
  reporter: [['list']],
  use: { ...base.use, serviceWorkers: 'block', actionTimeout: 10_000 },
  projects: [
    { name: 'mobile', use: { browserName: 'chromium', viewport: { width: 360, height: 800 } } },
    { name: 'desktop', use: { browserName: 'chromium', viewport: { width: 1440, height: 900 } } },
  ],
});
