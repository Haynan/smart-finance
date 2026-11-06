import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { privateSession, clearFixtureMfa, localSession } from './local-auth';

test('US-02-04: cada integrante retoma rascunho e renda não vira confirmada', async ({
  page,
  context,
}) => {
  await localSession(context);
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { name: 'Proteção com MFA' })).toBeVisible();
  await expect(page.getByLabel('Renda para preparar')).toHaveCount(0);
  const client = await privateSession(context);
  const existing = (await client.from('my_onboarding').select('version').maybeSingle()).data;
  expect(
    (
      await client.rpc('save_onboarding', {
        p_name: 'Integrante B sintético',
        p_step: 'profile',
        p_version: existing?.version ?? 0,
        p_key: crypto.randomUUID(),
      })
    ).data,
  ).toMatchObject({ ok: true });
  await page.goto('/onboarding');
  await expect(page.getByRole('heading', { name: 'Sua preparação' })).toBeVisible();
  await page.getByLabel('Nome de exibição').fill('Integrante B sintético');
  await page.getByRole('button', { name: 'Salvar e continuar' }).click();
  await expect(page.getByLabel('Renda para preparar')).toBeVisible();
  await page.getByLabel('Renda para preparar').fill('1.234,56');
  await page.getByLabel('Competência da renda').fill('11/2026');
  await page.getByRole('button', { name: 'Salvar e continuar' }).click();
  await expect(page.getByLabel('Corte inicial para preparar')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Corte inicial para preparar')).toBeVisible();
  await page.getByLabel('Corte inicial para preparar').fill('06/11/2026');
  await page.getByRole('button', { name: 'Salvar e continuar' }).click();
  await expect(page.getByText('Integração bancária: não liberada')).toBeVisible();
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `test-results/sprint02-preparation-${width}.png`,
      fullPage: true,
    });
  }
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.getByRole('button', { name: 'Revisar preparação' }).click();
  await expect(page.getByRole('dialog')).toContainText(
    'Rascunho; não confirma renda nem altera o corte da família.',
  );
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Preparação salva' })).toBeVisible();
  expect(
    (await client.from('my_onboarding').select('income_cents,step').single()).data,
  ).toMatchObject({ income_cents: '123456', step: 'ready' });
  await expect(page.getByRole('link', { name: 'Começar com registros manuais' })).toBeVisible();
  await clearFixtureMfa();
});
