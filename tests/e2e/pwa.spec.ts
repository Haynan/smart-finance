import { test, expect } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';

test('US-02-05: PWA instala recursos públicos, falha fechada offline e limpa resíduos no logout', async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  const manifest = await page.request.get('/manifest.webmanifest');
  expect(manifest.status()).toBe(200);
  expect(await manifest.json()).toMatchObject({
    display: 'standalone',
    start_url: '/app',
    background_color: '#0c0a09',
    theme_color: '#0c0a09',
    icons: expect.arrayContaining([
      expect.objectContaining({ sizes: '192x192' }),
      expect.objectContaining({ sizes: '512x512' }),
    ]),
  });
  await page.goto('/login');
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute(
    'content',
    /viewport-fit=cover/,
  );
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', '#0c0a09');
  await expect(page.locator('meta[name="mobile-web-app-capable"]')).toHaveAttribute(
    'content',
    'yes',
  );
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
    'content',
    'black-translucent',
  );
  const client = await privateSession(context);
  await page.goto('/app/configuracoes');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
  const cdp = await context.newCDPSession(page);
  await expect
    .poll(async () => (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors)
    .toEqual([]);
  const paths = await page.evaluate(async () =>
    (
      await Promise.all(
        (await caches.keys()).map(async (name) =>
          (await (await caches.open(name)).keys()).map((request) => new URL(request.url).pathname),
        ),
      )
    )
      .flat()
      .sort(),
  );
  expect(paths).toEqual([
    '/icons/finance-v1-192.png',
    '/icons/finance-v1-512.png',
    '/offline-v1.html',
  ]);
  const draft = (await client.from('my_onboarding').select('version').maybeSingle()).data;
  expect(
    (
      await client.rpc('save_onboarding', {
        p_name: 'Integrante B sintético',
        p_income: '123456',
        p_period: '2026-11-01',
        p_cutoff: '2026-11-06',
        p_step: 'integrations',
        p_version: draft?.version ?? 0,
        p_key: crypto.randomUUID(),
      })
    ).data,
  ).toMatchObject({ ok: true });
  await page.goto('/onboarding');
  await page.getByRole('button', { name: 'Revisar preparação' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Confirmar', exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(async () => {
      try {
        await fetch('/auth/logout', { method: 'POST' });
        return true;
      } catch {
        return false;
      }
    }),
  ).toBe(false);
  await expect(page.getByRole('alert').filter({ hasText: 'Sem conexão' })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText(/R\$\s1.234,56/);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await context.setOffline(true);
  await expect(page.getByRole('heading', { name: 'Histórico de alterações' })).toBeHidden();
  await page.goto('/app/configuracoes');
  await expect(page.getByRole('heading', { name: 'Sem conexão' })).toBeVisible();
  await expect(page.getByRole('button')).toHaveCount(0);
  await expect(page.getByText('Histórico de alterações')).toHaveCount(0);
  await context.setOffline(false);
  await page.goto('/app/configuracoes');
  await page.evaluate(async () => {
    localStorage.setItem('sprint02-probe', 'synthetic');
    await (
      await caches.open('dirty-before-logout')
    ).put('/app', new Response('synthetic-private-marker'));
  });
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await page.evaluate(() => localStorage.getItem('sprint02-probe'))).toBe(null);
  expect(await page.evaluate(() => caches.has('dirty-before-logout'))).toBe(false);
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Histórico de alterações' })).toHaveCount(0);
  await expect(
    page.getByRole('heading', {
      name: /^(Seu orçamento, compartilhado com cuidado\.|Sem conexão)$/,
    }),
  ).toBeVisible();
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login\?error=access/);
  await clearFixtureMfa();
});
