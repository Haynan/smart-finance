import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { monthlyPlanSchema } from '../../src/domain/monthly-plan';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

test('US-07-04 @a11y: limite e receita prevista permanecem separados de renda, consumo e caixa', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const categoryName = 'Consumo sintético ' + suffix;
    const incomeName = 'Receita sintética ' + suffix;
    const period = '2069-09-01';
    const created = z.object({ id: z.uuid() });
    const category = parseResult(
      (
        await client.rpc('create_category', {
          p_payload: { name: categoryName, kind: 'CONSUMPTION' },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Categoria sintética para o orçamento',
        })
      ).data,
      created,
    );
    if (!category.ok) throw new Error('Categoria sintética indisponível.');
    const incomeBefore = await client
      .from('income_periods_read')
      .select('id', { count: 'exact', head: true })
      .eq('period', period);
    expect(incomeBefore.error).toBeNull();

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/compromissos?periodo=2069-09');
    await page.getByRole('link', { name: 'Orçamento', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Orçamento', exact: true, level: 1 }),
    ).toBeVisible();
    const limit = page.getByRole('region', { name: 'Limite mensal' });
    await limit.getByLabel('Categoria', { exact: true }).selectOption(category.data.id);
    await limit.getByLabel(/Limite em reais/).fill('500,90');
    await limit.getByLabel('Justificativa', { exact: true }).fill('Teto sintético ' + suffix);
    const limitSave = limit.getByRole('button', { name: 'Salvar limite', exact: true });
    await limitSave.focus();
    await page.keyboard.press('Enter');
    await expect(limit.getByText('Limite salvo.', { exact: true })).toBeVisible();
    const categories = page.getByRole('list', { name: 'Consumo por competência' });
    await expect(categories.getByRole('listitem').filter({ hasText: categoryName })).toContainText(
      /R\$\s*500,90/,
    );

    const income = page.getByRole('region', { name: 'Receita prevista', exact: true });
    await income.getByLabel('Descrição', { exact: true }).fill(incomeName);
    await income.getByLabel('Data prevista', { exact: true }).fill('10/09/2069');
    await income.getByLabel(/Valor em reais/).fill('987,60');
    await income.getByLabel('Justificativa', { exact: true }).fill('Previsão sintética ' + suffix);
    await income.getByRole('button', { name: 'Salvar receita prevista', exact: true }).click();
    await expect(income.getByText('Receita prevista salva.', { exact: true })).toBeVisible();
    await expect(
      page
        .getByRole('list', { name: 'Receitas previstas' })
        .getByRole('listitem')
        .filter({ hasText: incomeName }),
    ).toContainText(/R\$\s*987,60/);
    await expect(page.getByText('Não calculável', { exact: true }).first()).toBeVisible();

    const [planResponse, incomeRow, incomeAfter] = await Promise.all([
      client.rpc('read_monthly_plan', { p_period: period, p_page: 1 }),
      client
        .from('expected_incomes_read')
        .select('cents,expected_on')
        .eq('description', incomeName)
        .single(),
      client
        .from('income_periods_read')
        .select('id', { count: 'exact', head: true })
        .eq('period', period),
    ]);
    const plan = parseResult(planResponse.data, monthlyPlanSchema);
    if (!plan.ok) throw new Error('Projeção sintética indisponível.');
    expect(plan.data.confirmedIncomeCents).toBeNull();
    expect(plan.data.cash.committedBasisPoints).toBeNull();
    expect(incomeRow.error).toBeNull();
    expect(incomeRow.data).toEqual({ cents: '98760', expected_on: '2069-09-10' });
    expect(incomeAfter.error).toBeNull();
    expect(incomeAfter.count).toBe(incomeBefore.count);

    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s*(500,90|987,60)/)).toHaveCount(0);
  } finally {
    await clearFixtureMfa();
  }
});
