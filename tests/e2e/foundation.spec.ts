import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('US-00-02: base inicial abre sem erro nem contato com a Pluggy', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route(/pluggy\.ai/, () => {
    throw new Error('Chamada Pluggy proibida na Sprint 00');
  });
  await page.goto('/');
  await expect(page).toHaveTitle('Finanças do Casal');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByText(/Nenhuma conta pessoal está conectada/)).toBeVisible();
  expect(errors).toEqual([]);
  for (const width of [320, 360, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
  }
});

test('@a11y: tela inicial acessível em português', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(result.violations).toEqual([]);
});
