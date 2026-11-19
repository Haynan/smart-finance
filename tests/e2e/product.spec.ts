import { test, expect } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';
import AxeBuilder from '@axe-core/playwright';

test('US-02-01: navegação desktop/mobile, teclado e retorno de foco', async ({
  page,
  context,
}, testInfo) => {
  await page.goto('/app/lancamentos');
  await expect(page).toHaveURL(/\/login\?error=access/);
  await privateSession(context);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app');
  await expect(page.getByRole('navigation', { name: 'Navegação principal' })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Pular para o conteúdo' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#conteudo')).toBeFocused();
  await expect(page.getByLabel('Período')).toBeVisible();
  await expect(page.getByLabel('Período')).toHaveValue(/^\d{2}\/\d{4}$/);
  await page.getByLabel('Período').fill('13/2026');
  await page.getByLabel('Período').press('Tab');
  await expect(page.getByRole('alert').filter({ hasText: 'MM/aaaa' })).toBeVisible();
  await expect(page.getByLabel('Período')).toHaveValue('13/2026');
  await page.getByLabel('Período').fill('12/2026');
  await page.getByLabel('Período').press('Tab');
  await expect(page).toHaveURL(/periodo=2026-12/);
  await expect(page.getByLabel('Perspectiva')).toBeVisible();
  await page.getByLabel('Perspectiva').selectOption('b');
  await expect(page).toHaveURL(/perspectiva=b/);
  await page
    .getByRole('navigation', { name: 'Navegação principal' })
    .getByRole('link', { name: 'Contas e cartões' })
    .click();
  await expect(page).toHaveURL(/\/app\/contas\?.*periodo=2026-12/);
  await expect(page.getByRole('heading', { name: 'Contas e categorias' })).toBeVisible();
  const privacyNavigations: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (
      url.pathname === '/app/contas' &&
      url.searchParams.get('ocultar') === '1' &&
      request.headers().rsc === '1' &&
      !request.headers()['next-router-prefetch']
    )
      privacyNavigations.push(url.pathname);
  });
  await page.getByRole('button', { name: 'Ocultar valores' }).click();
  await expect(page).toHaveURL(/ocultar=1/);
  expect(privacyNavigations).toEqual([]);
  await expect(page.getByRole('button', { name: 'Mostrar valores' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('navigation', { name: 'Navegação mobile' })).toBeVisible();
  await expect(
    page.getByRole('navigation', { name: 'Navegação mobile' }).locator('a,button'),
  ).toHaveCount(5);
  const more = page.getByRole('button', { name: 'Mais', exact: true });
  await more.click();
  await expect(page.getByRole('dialog', { name: 'Mais opções' })).toBeVisible();
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  const colors = await page.getByRole('button', { name: 'Mostrar valores' }).evaluate((el) => ({
    background: getComputedStyle(el).backgroundColor,
    color: getComputedStyle(el).color,
  }));
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(
    await page.getByRole('button', { name: 'Mostrar valores' }).evaluate((el) => ({
      background: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    })),
  ).toEqual(colors);
  for (const width of [320, 360, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    if (width === 390 || width === 1440)
      await page.screenshot({
        path: testInfo.outputPath(`sprint02-shell-${width}.png`),
        fullPage: false,
      });
  }
  await page.setViewportSize({ width: 713, height: 394 });
  await more.click();
  const menuBounds = await page.getByRole('dialog', { name: 'Mais opções' }).boundingBox();
  expect(menuBounds!.y).toBeGreaterThanOrEqual(0);
  expect(menuBounds!.y + menuBounds!.height).toBeLessThanOrEqual(394);
  await page.getByRole('dialog').getByRole('link', { name: 'Configurações' }).focus();
  await expect(
    page.getByRole('dialog').getByRole('link', { name: 'Configurações' }),
  ).toBeInViewport();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  await clearFixtureMfa();
});

test('US-02-02: desfazer registra reversão e preserva o evento original', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const previous = (await client.from('households').select('name').single()).data!.name;
  const reason = `Prova de desfazer ${crypto.randomUUID()}`;
  await page.goto('/settings/security');
  await page.getByLabel('Nome', { exact: true }).fill('Nome temporário sintético');
  await page.getByLabel('Motivo da alteração').fill(reason);
  await page.getByRole('button', { name: 'Salvar nome' }).click();
  await expect(page.getByRole('heading', { name: 'Nome atualizado' })).toBeVisible();
  const original = (await client.from('audit_events').select('id').eq('reason', reason).single())
    .data!.id;
  await page.getByRole('button', { name: 'Desfazer alteração', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Alteração desfeita' })).toBeVisible();
  expect((await client.from('households').select('name').single()).data?.name).toBe(previous);
  expect((await client.from('audit_events').select('id').eq('id', original)).data).toHaveLength(1);
  expect(
    (await client.from('audit_events').select('id').eq('reverses', original)).data,
  ).toHaveLength(1);
  await clearFixtureMfa();
});

test('US-02-02: conflito do servidor preserva nome e motivo preenchidos', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const household = (await client.from('households').select('version').single()).data!;
  await page.goto('/settings/security');
  await page.getByLabel('Nome', { exact: true }).fill('');
  await page.getByLabel('Motivo da alteração').fill('ab');
  await page.getByRole('button', { name: 'Salvar nome' }).click();
  await expect(page.locator('#household-name-error')).toHaveText('Informe o nome da família.');
  await expect(page.locator('#rename-reason-error')).toContainText('três caracteres');
  await page.getByLabel('Nome', { exact: true }).fill('Nome preservado após erro');
  await page.getByLabel('Motivo da alteração').fill('Motivo preservado após erro');
  const concurrent = await client.rpc('update_household_name', {
    p_name: 'Alteração concorrente sintética',
    p_reason: 'Prova de preservação de campos',
    p_version: household.version,
    p_key: crypto.randomUUID(),
  });
  expect(concurrent.data).toMatchObject({ ok: true });
  await page.getByRole('button', { name: 'Salvar nome' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Recarregue' })).toBeVisible();
  await expect(page.getByLabel('Nome', { exact: true })).toHaveValue('Nome preservado após erro');
  await expect(page.getByLabel('Motivo da alteração')).toHaveValue('Motivo preservado após erro');
  await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && response.url().endsWith('/settings/security'),
    ),
    page.getByRole('button', { name: 'Salvar nome' }).click(),
  ]);
  await expect(page.getByRole('alert').filter({ hasText: 'Recarregue' })).toBeVisible();
  expect((await client.from('households').select('name').single()).data?.name).toBe(
    'Alteração concorrente sintética',
  );
  await clearFixtureMfa();
});

test('US-02-02: desfazer antigo não sobrescreve uma edição posterior', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  await page.goto('/settings/security');
  await page.getByLabel('Nome', { exact: true }).fill('Edição antes da concorrência');
  await page.getByLabel('Motivo da alteração').fill('Prova de desfazer com conflito');
  await page.getByRole('button', { name: 'Salvar nome' }).click();
  await expect(page.getByRole('heading', { name: 'Nome atualizado' })).toBeVisible();
  const current = (await client.from('households').select('version').single()).data!;
  expect(
    (
      await client.rpc('update_household_name', {
        p_name: 'Edição posterior preservada',
        p_reason: 'Alteração posterior sintética',
        p_version: current.version,
        p_key: crypto.randomUUID(),
      })
    ).data,
  ).toMatchObject({ ok: true });
  await page.getByRole('button', { name: 'Desfazer alteração', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Recarregue' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Alteração desfeita' })).toHaveCount(0);
  expect((await client.from('households').select('name').single()).data?.name).toBe(
    'Edição posterior preservada',
  );
  await clearFixtureMfa();
});
