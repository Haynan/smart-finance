import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { z } from 'zod';
import {
  bankDifferencePreviewSchema,
  bankDifferenceSchema,
  type BankDifferencePayload,
} from '../../src/domain/bank-difference';
import {
  bankReconciliationPreviewSchema,
  type BankReconciliationPayload,
} from '../../src/domain/bank-reconciliation';
import { formatCivil, formatPeriod } from '../../src/domain/dates/civil';
import { financialReportSchema } from '../../src/domain/financial-report';
import { formatBRL } from '../../src/domain/money/format';
import { reviewPreviewSchema, type ReviewPayload } from '../../src/domain/transaction-review';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const exact = { exact: true };
const id = z.object({ id: z.uuid() });
const bankRow = id.extend({
  version: z.number().int().positive(),
  description: z.string(),
  source: z.literal('CSV'),
  status: z.literal('POSTED'),
});
const command = (reason: string, version = 0) => ({
  p_version: version,
  p_key: crypto.randomUUID(),
  p_reason: reason,
});

function approved<S extends z.ZodType>(raw: { data: unknown; error: unknown }, schema: S) {
  expect(raw.error).toBeNull();
  const result = parseResult(raw.data, schema);
  if (!result.ok) throw new Error(`${result.code} · ${result.message}`);
  return result.data;
}

async function importCsv(page: Page, accountId: string, month: string, rows: string[]) {
  await page.goto(`/app/importacoes/nova?periodo=${month}`);
  const form = page.getByRole('form', { name: 'Preparar importação de extrato', exact: true });
  await form.getByLabel('Conta do extrato', exact).selectOption(accountId);
  await form.getByLabel('Formato do arquivo', exact).selectOption('CSV');
  await form.getByLabel('Arquivo sintético', exact).setInputFiles({
    name: 'relatorio-e03-sintetico.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(['Data;Descrição;Valor', ...rows].join('\n')),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page
    .getByLabel('Motivo da importação', exact)
    .fill('Extrato exclusivamente sintético de E03');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}

async function prepare(client: Client, page: Page) {
  const [members, firstIncome, firstObligation, firstMovement, firstClosure] = await Promise.all([
    client.from('household_members').select('id').eq('active', true).order('member_order'),
    client.from('income_periods_read').select('period').order('period').limit(1).maybeSingle(),
    client.from('obligations_read').select('period').order('period').limit(1).maybeSingle(),
    client.from('review_transactions_read').select('period').order('period').limit(1).maybeSingle(),
    client.from('period_closures').select('period').order('period').limit(1).maybeSingle(),
  ]);
  for (const response of [members, firstIncome, firstObligation, firstMovement, firstClosure])
    expect(response.error).toBeNull();
  const [a] = z.tuple([id, id]).parse(members.data);
  // Competência e caixa precedem os fatos existentes, inclusive numa reexecução da fixture.
  const priorYears = [
    firstIncome.data,
    firstObligation.data,
    firstMovement.data,
    firstClosure.data,
  ].map((row) => Number(row?.period.slice(0, 4) ?? '2001'));
  const year = String(Math.min(2001, ...priorYears) - 1).padStart(4, '0');
  const competence = `${year}-03`;
  const cash = `${year}-04`;
  const paidOn = `${cash}-02`;
  const suffix = crypto.randomUUID().slice(0, 8);

  const category = async (label: string, kind: 'FINANCING' | 'CONSUMPTION') => {
    const name = `${label} ${suffix}`;
    const row = approved(
      await client.rpc('create_category', {
        p_payload: { name, kind },
        ...command('Cadastrar categoria para relatório sintético'),
      }),
      id,
    );
    return { ...row, name };
  };
  const [home, services, principal] = await Promise.all([
    category('Moradia E03', 'CONSUMPTION'),
    category('Serviços E03', 'CONSUMPTION'),
    category('Principal E03', 'FINANCING'),
  ]);
  const account = approved(
    await client.rpc('create_manual_account', {
      p_payload: {
        name: `Banco E03 ${suffix}`,
        type: 'BANK',
        ownership: 'INDIVIDUAL',
        ownerId: a.id,
      },
      ...command('Criar conta bancária exclusivamente sintética'),
    }),
    id,
  );

  approved(
    await client.rpc('save_monthly_plan_entry', {
      p_payload: { kind: 'LIMIT', period: `${competence}-01`, categoryId: home.id, cents: '70000' },
      ...command('Definir teto gerencial sintético'),
    }),
    id,
  );

  const items = [
    {
      name: 'Financiamento',
      categoryId: principal.id,
      expected: '262500',
      paid: '268000',
      initial: '262500',
      csv: '-2680,00',
    },
    {
      name: 'Condomínio',
      categoryId: home.id,
      expected: '60000',
      paid: '60000',
      initial: '60000',
      csv: '-600,00',
    },
    {
      name: 'Internet',
      categoryId: services.id,
      expected: '12000',
      paid: '11500',
      initial: '11500',
      csv: '-115,00',
    },
    {
      name: 'Seguro',
      categoryId: services.id,
      expected: '18000',
      paid: null,
      initial: null,
      csv: null,
    },
  ] as const;
  const expenseName = (label: string) => `${label} E03 ${suffix}`;
  const fundingName = expenseName('Recebimento de empréstimo');
  await importCsv(page, account.id, cash, [
    ...items.flatMap(({ name, csv }) =>
      csv === null ? [] : [`${formatCivil(paidOn)};${expenseName(name)};${csv}`],
    ),
    `${formatCivil(paidOn)};${fundingName};411,00`,
  ]);
  const imported = await client
    .from('review_transactions_read')
    .select('id,version,description,source,status')
    .eq('account_id', account.id);
  expect(imported.error).toBeNull();
  const movements = z.array(bankRow).length(4).parse(imported.data);
  const sourceFor = (name: string) =>
    bankRow.parse(movements.find((row) => row.description === name));
  for (const item of items) {
    const recurrence = approved(
      await client.rpc('create_recurrence', {
        p_payload: {
          description: expenseName(item.name),
          kind: 'FIXED',
          categoryId: item.categoryId,
          accountId: account.id,
          operationalPayerId: a.id,
          firstPeriod: `${competence}-01`,
          firstDueDate: `${competence}-15`,
          intervalMonths: 1,
          occurrenceCount: 1,
          regularCents: item.expected,
          responsibility: { mode: 'HALF' },
        },
        p_key: crypto.randomUUID(),
      }),
      id,
    );
    if (item.paid === null) continue;
    const selected = await client
      .from('calendar_occurrences_read')
      .select('obligation_id')
      .eq('recurrence_id', recurrence.id)
      .eq('period', `${competence}-01`)
      .single();
    expect(selected.error).toBeNull();
    const obligationId = z.uuid().parse(selected.data?.obligation_id);
    const source = sourceFor(expenseName(item.name));
    const pay: BankReconciliationPayload = {
      transactionId: source.id,
      transactionVersion: source.version,
      contributions: [item.paid, '0'],
      allocations: [
        { obligationId, obligationVersion: 1, cents: item.initial, reportVersion: null },
      ],
    };
    const preview = approved(
      await client.rpc('preview_bank_reconciliation', { p_payload: pay }),
      bankReconciliationPreviewSchema,
    );
    const receipt = approved(
      await client.rpc('record_bank_reconciliation', {
        p_payload: pay,
        p_preview: preview,
        ...command('Conciliar desembolso sintético de E03', preview.paymentVersion),
      }),
      id,
    );
    if (item.name === 'Condomínio') continue;
    const difference = approved(
      await client.rpc('read_bank_difference', {
        p_payment_id: receipt.id,
        p_obligation_id: obligationId,
      }),
      bankDifferenceSchema,
    );
    const isFee = item.name === 'Financiamento';
    const composition: BankDifferencePayload = {
      paymentId: difference.paymentId,
      paymentVersion: difference.paymentVersion,
      obligationId,
      obligationVersion: difference.obligationVersion,
      explanationVersion: difference.explanationVersion,
      decision: 'EXPLAIN',
      regularCents: null,
      future: null,
      applyPendingCents: isFee ? '5500' : '0',
      settle: true,
      adjustments: [
        {
          kind: isFee ? 'LATE_FEE' : 'DISCOUNT',
          signedCents: isFee ? '5500' : '-500',
          avoidable: isFee,
          reason: isFee ? 'Multa de atraso confirmada em E03' : 'Desconto de E03 confirmado',
          policy: isFee ? { mode: 'PERSONAL_A' } : { mode: 'MATCH_REGULAR' },
          categoryId: isFee ? home.id : services.id,
        },
      ],
    };
    const compositionPreview = approved(
      await client.rpc('preview_bank_difference', { p_payload: composition }),
      bankDifferencePreviewSchema,
    );
    approved(
      await client.rpc('record_bank_difference', {
        p_payload: composition,
        p_preview: compositionPreview,
        ...command(
          'Registrar composição financeira confirmada de E03',
          composition.explanationVersion,
        ),
      }),
      id,
    );
  }

  const funding = sourceFor(fundingName);
  const classification: ReviewPayload = {
    economicType: 'LOAN_RECEIPT',
    categoryId: null,
    operatorId: null,
    records: [
      {
        id: funding.id,
        version: funding.version,
        obligationId: null,
        obligationVersion: null,
        purchase: null,
      },
    ],
  };
  const classificationPreview = approved(
    await client.rpc('preview_transaction_classification', { p_payload: classification }),
    reviewPreviewSchema,
  );
  const classified = await client.rpc('classify_transactions', {
    p_payload: classification,
    p_preview: classificationPreview,
    ...command('Classificar ingresso de empréstimo sintético'),
  });
  expect(classified.error).toBeNull();
  expect(classified.data).toMatchObject({ ok: true });
  return {
    competence,
    cash,
    home,
    services,
    principal,
    internet: expenseName('Internet'),
    insurance: expenseName('Seguro'),
    fundingName,
  };
}

async function amount(scope: Locator, label: string, cents: string) {
  await expect(scope.getByText(label, exact).locator('..')).toContainText(formatBRL(cents));
}

test('US-10-04 / E03: distingue consumo por competência, custos e movimentos de caixa', async ({
  page,
  context,
}) => {
  test.setTimeout(75_000);
  const client = await privateSession(context);
  try {
    const { competence, cash, home, services, principal, internet, insurance, fundingName } =
      await prepare(client, page);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/app?periodo=${competence}`);
    await expect(
      page.getByRole('heading', { name: 'Visão geral', level: 1, exact: true }),
    ).toBeVisible();
    const indicators = page.getByRole('region', { name: 'Indicadores principais', exact: true });
    const indicator = (name: string) => indicators.getByRole('region', { name, exact: true });
    await expect(indicator('Despesas da competência')).toContainText(formatBRL('95000'));
    await expect(indicator('Pagamentos confirmados')).toContainText(formatBRL('339500'));
    await expect(indicator('Dívida externa em aberto')).toBeVisible();
    await expect(indicator('Renda comprometida')).toContainText('Não calculável');
    await expect(
      page.getByRole('region', { name: 'Pendências prioritárias', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Próximos vencimentos', exact: true }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Ver relatórios', exact: true }).press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Relatórios', level: 1, exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`periodo=${competence}`));

    const comparison = page.getByRole('region', { name: 'Contas previstas e pagas', exact: true });
    await amount(comparison, 'Valor esperado', '352500');
    await amount(comparison, 'Pago conciliado', '339500');
    await amount(comparison, 'Pagamento não localizado', '18000');
    const adjustments = page.getByRole('region', { name: 'Ajustes e diferenças', exact: true });
    await amount(adjustments, 'Custo evitável bruto', '5500');
    await amount(adjustments, 'Descontos confirmados', '500');
    await expect(adjustments).not.toContainText(formatBRL('13000'));
    const income = page.getByRole('region', { name: 'Renda e pontualidade', exact: true });
    await expect(income.getByText('Renda ausente', exact)).toBeVisible();
    await expect(income.getByText('Renda comprometida', exact).locator('..')).toContainText(
      'Não calculável',
    );

    const settlement = page.getByRole('region', { name: 'Acerto e dívidas', exact: true });
    await expect(settlement.getByRole('link', { name: 'Ver acerto', exact: true })).toHaveAttribute(
      'href',
      new RegExp(`/app/acerto\\?.*periodo=${competence}`),
    );
    const expenses = page.getByRole('region', { name: 'Gastos por categoria', exact: true });
    const chart = expenses.locator('figure[aria-label="Gráfico de gastos por categoria"]');
    const table = expenses.getByRole('table', { name: 'Gastos por categoria', exact: true });
    await expect(chart).toBeVisible();
    await expect(chart).toContainText(formatPeriod(competence));
    await expect(table).toBeVisible();
    for (const [name, cents] of [
      [home.name, '65500'],
      [services.name, '29500'],
    ]) {
      await expect(chart).toContainText(name);
      await expect(chart).toContainText(formatBRL(cents));
      await expect(table.getByRole('row').filter({ hasText: name })).toContainText(
        formatBRL(cents),
      );
    }
    await expect(expenses).not.toContainText(principal.name);

    await page.setViewportSize({ width: 360, height: 800 });
    const cards = expenses.getByRole('list', { name: 'Gastos por categoria', exact: true });
    const housingCard = cards.getByRole('listitem').filter({ hasText: home.name });
    await amount(housingCard, 'Limite de orçamento', '70000');
    await amount(housingCard, 'Saldo do limite', '4500');
    const servicesCard = cards.getByRole('listitem').filter({ hasText: services.name });
    await expect(servicesCard).toContainText(formatBRL('29500'));
    const detail = servicesCard.getByRole('link', {
      name: `Ver lançamentos de ${services.name}`,
      exact: true,
    });
    await expect(detail).toHaveAttribute('href', new RegExp(`categoria=${services.id}`));
    await detail.press('Enter');
    const sources = page.getByRole('region', {
      name: `Lançamentos de ${services.name}`,
      exact: true,
    });
    await expect(sources).toContainText(internet);
    await expect(sources).toContainText(insurance);
    await expect(sources).not.toContainText(fundingName);
    await page.getByRole('link', { name: 'Voltar às categorias', exact: true }).click();
    await expect(chart).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(chart).toHaveCount(0);
    await expect(expenses).not.toContainText(/655,00|295,00/);
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).press('Enter');
    await expect(chart).toBeVisible();

    const basis = page.getByRole('navigation', { name: 'Base do relatório', exact: true });
    const cashTab = basis.getByRole('link', { name: 'Caixa', exact: true });
    await cashTab.press('Enter');
    await expect(cashTab).toHaveAttribute('aria-current', 'page');
    const cashFlow = page.getByRole('region', { name: 'Fluxo de caixa', exact: true });
    await amount(cashFlow, 'Entradas efetivas', '0');
    await amount(cashFlow, 'Saídas efetivas', '0');
    const period = page.getByLabel('Período', exact);
    await period.fill(formatPeriod(cash));
    await period.press('Tab');
    await expect(page).toHaveURL(new RegExp(`periodo=${cash}`));
    await amount(cashFlow, 'Entradas efetivas', '41100');
    await amount(cashFlow, 'Saídas efetivas', '339500');
    await amount(cashFlow, 'Variação de caixa', '-298400');
    const projection = page.getByRole('region', { name: 'Projeção de caixa', exact: true });
    await expect(projection.getByText('Saldo simulado do mês', exact).locator('..')).toContainText(
      'Não calculável',
    );
    const cashMonth = approved(
      await client.rpc('read_financial_report', { p_period: `${cash}-01`, p_page: 1 }),
      financialReportSchema,
    );
    expect(cashMonth.report).toMatchObject({
      competence: { expensesCents: '0' },
      income: { status: 'MISSING', confirmedCents: null, committedBasisPoints: null },
      cash: { inCount: 1, outCount: 3 },
    });
    expect(cashMonth.categories.rows).toEqual([]);
    await basis.getByRole('link', { name: 'Competência', exact: true }).press('Enter');
    await expect(income.getByText('Renda comprometida', exact).locator('..')).toContainText(
      'Não calculável',
    );
    await expect(expenses.getByText(fundingName, exact)).toHaveCount(0);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-11-04 / UX-06,16: intervalo do relatório segue para CSV e filtros locais não passam ao menu', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await privateSession(context);
  try {
    await page.goto(
      '/app/relatorios?periodo=2049-03&perspectiva=b&ocultar=1&visao=caixa&pagina=2&inicio=2049-02&fim=2049-05',
    );
    const main = page.locator('main');
    await expect(main.getByText(/O relatório exibe uma competência por vez/)).toBeVisible();
    const mobile = page.getByRole('navigation', { name: 'Navegação mobile', exact: true });
    await expect(mobile.getByRole('link', { name: 'Compromissos', exact: true })).toHaveAttribute(
      'href',
      '/app/compromissos?periodo=2049-03&perspectiva=b&ocultar=1',
    );
    const more = mobile.getByRole('button', { name: 'Mais', exact: true });
    await more.press('Enter');
    const menu = page.getByRole('dialog', { name: 'Mais opções', exact: true });
    await expect(menu.getByRole('link', { name: 'Contas e cartões', exact: true })).toHaveAttribute(
      'href',
      '/app/contas?periodo=2049-03&perspectiva=b&ocultar=1',
    );
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await main.getByRole('link', { name: 'Exportar intervalo em CSV', exact: true }).press('Enter');
    await expect(page.getByLabel('Período inicial', exact)).toHaveValue('02/2049');
    await expect(page.getByLabel('Período final', exact)).toHaveValue('05/2049');
    await expect(page.getByRole('button', { name: 'Mostrar valores', exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  } finally {
    await clearFixtureMfa();
  }
});
