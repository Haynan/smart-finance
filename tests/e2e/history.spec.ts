import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { privateSession, clearFixtureMfa } from './local-auth';

test('US-02-03: histórico paginado volta do detalhe com filtros e tem cards equivalentes', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  let version = (await client.from('households').select('version').single()).data!.version;
  for (let index = 0; index < 11; index++) {
    const result = await client.rpc('update_household_name', {
      p_name: `Casa sintética ${index}`,
      p_reason: `Conferência de histórico ${index}`,
      p_version: version,
      p_key: crypto.randomUUID(),
    });
    expect(result.data).toMatchObject({ ok: true });
    version++;
  }
  const query = 'periodo=2026-11&perspectiva=b&ocultar=1&tipo=household.rename&ordem=asc&pagina=2';
  await page.goto(`/app/configuracoes?${query}`);
  await expect(page.getByRole('heading', { name: 'Histórico de alterações' })).toBeVisible();
  const table = page.getByRole('table', { name: 'Alterações registradas' });
  await expect(table.locator('tbody tr')).toHaveCount(5);
  const text = await table.innerText();
  await page.getByLabel('Selecionar esta página (5 registros)').check();
  await expect(
    page.getByRole('status').filter({ hasText: 'selecionados nesta página' }),
  ).toHaveText('5 selecionados nesta página');
  await table.getByRole('link', { name: 'Ver alteração' }).first().click();
  await expect(page.getByRole('heading', { name: 'Detalhe da alteração' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Configurações', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Voltar ao histórico' }).click();
  await expect(page).toHaveURL(`/app/configuracoes?${query}`);
  await expect(table).toHaveText(text.replace(/\s+/g, ' '), { useInnerText: true });
  await expect(
    page.getByRole('status').filter({ hasText: 'selecionados nesta página' }),
  ).toHaveText('0 selecionados nesta página');
  await page.getByRole('link', { name: 'Próxima página' }).click();
  await expect(page).toHaveURL(/pagina=3/);
  await expect(page.getByLabel('Tipo de alteração')).toHaveValue('household.rename');
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(table).toBeHidden();
  await expect(page.getByRole('list', { name: 'Alterações registradas' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  await page.getByLabel('Tipo de alteração').selectOption('sharing.accept');
  await page.getByRole('button', { name: 'Filtrar histórico' }).click();
  await expect(page).toHaveURL(/pagina=1/);
  await clearFixtureMfa();
});
