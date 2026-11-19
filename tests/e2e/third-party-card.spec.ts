import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { z } from 'zod';
import { formatCivil } from '../../src/domain/dates/civil';
import { monthlyPlanSchema } from '../../src/domain/monthly-plan';
import { formatBRL } from '../../src/domain/money/format';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const thirdParties = '/app/compromissos/terceiros';
const exact = { exact: true };
const cardBalance = '240000';

const defaultCalendar = {
  acquiredOn: '2077-11-20',
  purchase: ['2077-12-10', '2078-01-10', '2078-02-10', '2078-03-10', '2078-04-10', '2078-05-10'],
  repayment: ['2077-12-10', '2078-01-10', '2078-02-10', '2078-03-10', '2078-04-10', '2078-05-10'],
  after: '2078-06-01',
  repaymentCents: '40000',
};

const independentCalendar = {
  acquiredOn: '2085-11-20',
  purchase: ['2085-12-10', '2086-01-10', '2086-02-10', '2086-03-10', '2086-04-10', '2086-05-10'],
  repayment: ['2086-01-15', '2086-02-15', '2086-03-15'],
  after: '2086-06-01',
  repaymentCents: '80000',
};

type Calendar = typeof defaultCalendar;
const periodOf = (date: string) => date.slice(0, 7) + '-01';

async function newCardFixture(client: Client, calendar: Calendar) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const categoryName = 'Eletrodomésticos sintéticos ' + suffix;
  const created = await client.rpc('create_category', {
    p_payload: { name: categoryName, kind: 'CONSUMPTION' },
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Categoria exclusiva para a compra sintética',
  });
  expect(created.error).toBeNull();
  const category = parseResult(created.data, z.object({ id: z.uuid() }));
  if (!category.ok) throw new Error('Categoria sintética indisponível.');
  const categoryId = category.data.id;
  const periods = [...calendar.purchase.map(periodOf), calendar.after];
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Fortaleza' }).format(
    new Date(),
  );
  const postingWindow =
    'and(posting_date.gte.' +
    calendar.acquiredOn +
    ',posting_date.lt.' +
    calendar.after +
    '),posting_date.eq.' +
    today;
  async function countPostings() {
    const result = await client
      .from('settlement_postings_read')
      .select('id', { count: 'exact', head: true })
      .or(postingWindow);
    expect(result.error).toBeNull();
    expect(result.count).not.toBeNull();
    return result.count;
  }
  async function readPlan() {
    return Promise.all(
      periods.map(async (period) => {
        async function readPage(page: number) {
          const result = await client.rpc('read_monthly_plan', { p_period: period, p_page: page });
          expect(result.error).toBeNull();
          const plan = parseResult(result.data, monthlyPlanSchema);
          if (!plan.ok) throw new Error('Orçamento indisponível em ' + period);
          return plan.data;
        }
        const plan = await readPage(1);
        let categoryPage = 1;
        let rows = plan.categories.rows;
        let categoryRow = rows.find((row) => row.id === categoryId);
        while (!categoryRow && categoryPage * 20 < plan.categories.total) {
          categoryPage++;
          rows = (await readPage(categoryPage)).categories.rows;
          categoryRow = rows.find((row) => row.id === categoryId);
        }
        return {
          period,
          cash: BigInt(plan.cash.knownDueCents),
          financing: BigInt(plan.cash.financingDueCents),
          consumption: BigInt(categoryRow?.knownCents ?? '0'),
          categoryPage,
        };
      }),
    );
  }
  const [before, postingsBefore] = await Promise.all([readPlan(), countPostings()]);
  return {
    categoryId,
    categoryName,
    description: 'Compra sintética de geladeira ' + suffix,
    holder: 'Titular sintético ' + suffix,
    before,
    postingsBefore,
    readPlan,
    countPostings,
  };
}

type Fixture = Awaited<ReturnType<typeof newCardFixture>>;

async function fillPurchase(page: Page, fixture: Fixture, calendar: Calendar) {
  await page.goto(thirdParties + '?periodo=' + calendar.acquiredOn.slice(0, 7));
  await page.getByRole('link', { name: 'Cartões de terceiros', exact: true }).click();
  await page.getByRole('link', { name: 'Nova compra no cartão de terceiro', exact: true }).click();
  await page.getByLabel('Descrição', exact).fill(fixture.description);
  await page.getByLabel('Titular do cartão', exact).selectOption('NEW');
  await page.getByLabel('Nome do titular', exact).fill(fixture.holder);
  await page.getByLabel('Categoria de consumo', exact).selectOption(fixture.categoryId);
  await page.getByLabel('Data da compra', exact).fill(formatCivil(calendar.acquiredOn));
  await page.getByLabel('Valor da compra', exact).fill('2.400,00');
  await page.getByLabel('Encargos do reembolso', exact).fill('0,00');
  await page
    .getByLabel('Primeiro vencimento da compra', exact)
    .fill(formatCivil(calendar.purchase[0]));
  await page.getByLabel('Parcelas da compra', exact).fill('6');
  await page.getByLabel('Responsabilidade', exact).selectOption('CUSTOM_PERCENT');
  const percentages = page.getByLabel(/^Percentual de /);
  await expect(percentages).toHaveCount(2);
  await percentages.nth(0).fill('70,00');
  await percentages.nth(1).fill('30,00');
  await page
    .getByLabel('Justificativa', exact)
    .fill('Acordo sintético para comprovação dos calendários');
  return {
    copySchedule: page.getByRole('checkbox', { name: 'Usar o calendário da compra', exact: true }),
    repaymentDate: page.getByLabel('Primeiro vencimento do reembolso', exact),
    repaymentCount: page.getByLabel('Parcelas do reembolso', exact),
  };
}

async function expectAgenda(scope: Locator, calendar: Calendar) {
  const [purchase, repayment] = ['Parcelas da compra', 'Parcelas do reembolso'].map((name) =>
    scope.getByRole('list', { name, exact: true }).getByRole('listitem'),
  );
  await expect(purchase).toHaveCount(6);
  await expect(repayment).toHaveCount(calendar.repayment.length);
  await expect(purchase.first()).toContainText(formatCivil(calendar.purchase[0]));
  await expect(purchase.last()).toContainText(formatCivil(calendar.purchase.at(-1)!));
  await expect(purchase.last()).toContainText(/R\$\s*400,00/);
  await expect(repayment.first()).toContainText(formatCivil(calendar.repayment[0]));
  await expect(repayment.last()).toContainText(formatCivil(calendar.repayment.at(-1)!));
  await expect(repayment.last()).toContainText(formatBRL(calendar.repaymentCents));
}

async function previewPurchase(page: Page) {
  const trigger = page.getByRole('button', { name: 'Prévia da compra', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Confirmar compra no cartão de terceiro', exact: true }),
  ).toBeFocused();
  return { dialog, trigger };
}

async function confirmPurchase(page: Page, fixture: Fixture, calendar: Calendar) {
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByText('Compra registrada.', exact)).toBeFocused();
  await page.getByRole('link', { name: 'Ver compra', exact: true }).click();
  await expect(
    page
      .getByRole('region', { name: 'Detalhes da compra', exact: true })
      .getByRole('heading', { name: fixture.description, exact: true }),
  ).toBeVisible();
  await expectAgenda(page.getByRole('main'), calendar);
  return z.uuid().parse(new URL(page.url()).pathname.split('/').pop());
}

async function expectStoredCalendars(
  client: Client,
  cardId: string,
  fixture: Fixture,
  calendar: Calendar,
) {
  const [card, installments] = await Promise.all([
    client
      .from('third_party_cards_read')
      .select('preview,open_cents,remaining_installments')
      .eq('id', cardId)
      .single(),
    client
      .from('third_party_card_installments_read')
      .select('plan_kind,due_date,total_cents,paid_cents,open_cents')
      .eq('card_id', cardId)
      .order('plan_kind')
      .order('due_date'),
  ]);
  expect(card.error).toBeNull();
  expect(card.data).toMatchObject({
    open_cents: cardBalance,
    remaining_installments: calendar.repayment.length,
    preview: {
      payload: {
        categoryId: fixture.categoryId,
        responsibility: { mode: 'CUSTOM_PERCENT', points: ['7000', '3000'] },
      },
      acquisition: {
        totalCents: cardBalance,
        lastDueDate: calendar.purchase.at(-1),
        shares: ['168000', '72000'],
      },
      repayment: {
        totalCents: cardBalance,
        lastDueDate: calendar.repayment.at(-1),
        shares: ['168000', '72000'],
      },
    },
  });
  expect(installments.error).toBeNull();
  expect(installments.data).toEqual([
    ...calendar.purchase.map((due_date) => ({
      due_date,
      plan_kind: 'ACQUISITION',
      total_cents: '40000',
      paid_cents: '0',
      open_cents: '0',
    })),
    ...calendar.repayment.map((due_date) => ({
      due_date,
      plan_kind: 'REPAYMENT',
      total_cents: calendar.repaymentCents,
      paid_cents: '0',
      open_cents: calendar.repaymentCents,
    })),
  ]);
}

async function expectBudget(fixture: Fixture, calendar: Calendar) {
  const after = await fixture.readPlan();
  const monthsWithRepayment = new Set(calendar.repayment.map(periodOf));
  const monthsWithPurchase = new Set(calendar.purchase.map(periodOf));
  let cash = 0n;
  let consumption = 0n;
  for (const [index, old] of fixture.before.entries()) {
    const report = after[index];
    const expectedCash = monthsWithRepayment.has(old.period) ? BigInt(calendar.repaymentCents) : 0n;
    const expectedConsumption = monthsWithPurchase.has(old.period) ? 40_000n : 0n;
    expect(report.period).toBe(old.period);
    expect(report.cash - old.cash, 'Caixa ' + old.period).toBe(expectedCash);
    expect(report.financing - old.financing, 'Financiamento ' + old.period).toBe(expectedCash);
    expect(report.consumption - old.consumption, 'Consumo ' + old.period).toBe(expectedConsumption);
    cash += report.cash - old.cash;
    consumption += report.consumption - old.consumption;
  }
  expect(cash).toBe(240_000n);
  expect(consumption).toBe(240_000n);
  expect(await fixture.countPostings()).toBe(fixture.postingsBefore);
  return after;
}

test('US-09-02 / E04 @a11y: reembolso usa o calendário padrão de seis parcelas', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const fixture = await newCardFixture(client, defaultCalendar);
    await page.setViewportSize({ width: 360, height: 800 });
    const fields = await fillPurchase(page, fixture, defaultCalendar);
    await expect(fields.copySchedule).toBeChecked();
    await expect(fields.repaymentDate).toHaveValue('10/12/2077');
    await expect(fields.repaymentCount).toHaveValue('6');
    await expect(fields.repaymentDate).not.toBeEditable();
    await expect(fields.repaymentCount).not.toBeEditable();

    const { dialog, trigger } = await previewPurchase(page);
    await expectAgenda(dialog, defaultCalendar);
    await expect(dialog).toContainText(/R\$\s*2\.400,00/);
    const firstRepayment = dialog
      .getByRole('list', { name: 'Parcelas do reembolso', exact: true })
      .getByRole('listitem')
      .first();
    await expect(firstRepayment).toContainText(/R\$\s*280,00/);
    await expect(firstRepayment).toContainText(/R\$\s*120,00/);
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await previewPurchase(page);
    const cardId = await confirmPurchase(page, fixture, defaultCalendar);
    await expectStoredCalendars(client, cardId, fixture, defaultCalendar);
    await expectBudget(fixture, defaultCalendar);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s*(2\.400,00|400,00|280,00|120,00)/)).toHaveCount(0);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-09-02 / E05: seis parcelas da compra e três reembolsos preservam R$ 2.400 em cada visão', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const fixture = await newCardFixture(client, independentCalendar);
    const fields = await fillPurchase(page, fixture, independentCalendar);
    await fields.copySchedule.uncheck();
    await fields.repaymentDate.fill('15/01/2086');
    await fields.repaymentCount.fill('3');
    const { dialog } = await previewPurchase(page);
    await expectAgenda(dialog, independentCalendar);
    const cardId = await confirmPurchase(page, fixture, independentCalendar);
    await expectStoredCalendars(client, cardId, fixture, independentCalendar);
    const report = await expectBudget(fixture, independentCalendar);

    await page
      .getByRole('list', { name: 'Parcelas da compra', exact: true })
      .getByRole('link', { name: 'Parcela 1 de 6', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Parcela da compra no cartão de terceiro', exact: true }),
    ).toBeVisible();
    await expect(page.getByText('Compra financiada no cartão de terceiro.', exact)).toBeVisible();
    await page.getByRole('link', { name: 'Voltar ao cartão de terceiro', exact: true }).click();
    await page
      .getByRole('list', { name: 'Parcelas do reembolso', exact: true })
      .getByRole('link', { name: 'Parcela 1 de 3', exact: true })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Parcela de reembolso', exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Base do financiamento/)).toBeVisible();

    const may = report.find((item) => item.period === '2086-05-01');
    if (!may) throw new Error('Competência da última parcela indisponível.');
    await page.goto('/app/compromissos/orcamento?periodo=2086-05&pagina=' + may.categoryPage);
    const category = page
      .getByRole('table', { name: 'Consumo por competência', exact: true })
      .getByRole('row')
      .filter({ hasText: fixture.categoryName });
    await expect(category).toContainText(/R\$\s*400,00/);
    const cash = page
      .locator('dl > div')
      .filter({ has: page.getByText('Saídas conhecidas', exact) });
    await expect(cash).toContainText(formatBRL(may.cash.toString()));
  } finally {
    await clearFixtureMfa();
  }
});
