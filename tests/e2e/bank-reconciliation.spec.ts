import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { formatCivil } from '../../src/domain/dates/civil';
import {
  bankDifferencePreviewSchema,
  bankDifferenceSchema,
  type BankDifferencePayload,
} from '../../src/domain/bank-difference';
import {
  bankReconciliationPreviewSchema,
  type BankReconciliationPayload,
} from '../../src/domain/bank-reconciliation';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const identified = z.object({ id: z.uuid() });

function idOf(data: unknown) {
  const result = parseResult(data, identified);
  if (!result.ok) throw new Error('Fixture sintética de conciliação indisponível.');
  return result.data.id;
}

function civilBefore(days: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() - days);
  return date.toISOString().slice(0, 10);
}

async function bankFixture(client: Client, due = civilBefore(90)) {
  const suffix = crypto.randomUUID().slice(0, 8);
  const period = due.slice(0, 7);
  const member = await client.from('my_membership').select('member_id').single();
  const actorId = z.uuid().parse(member.data?.member_id);
  const [bank, category] = await Promise.all([
    client.rpc('create_manual_account', {
      p_payload: {
        name: 'Conta de conciliação ' + suffix,
        type: 'BANK',
        ownership: 'INDIVIDUAL',
        ownerId: actorId,
      },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Preparar banco exclusivamente sintético',
    }),
    client.rpc('create_category', {
      p_payload: { name: 'Despesas sintéticas ' + suffix, kind: 'CONSUMPTION' },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Preparar categoria sintética',
    }),
  ]);
  const accountId = idOf(bank.data);
  const categoryId = idOf(category.data);
  async function target(label: string, amount: string, adjustable = false) {
    const description = label + ' ' + suffix;
    const saved = await client.rpc('create_recurrence', {
      p_payload: {
        description,
        kind: adjustable ? 'ADJUSTABLE' : 'FIXED',
        categoryId,
        accountId,
        operationalPayerId: actorId,
        firstPeriod: period + '-01',
        firstDueDate: due,
        intervalMonths: 1,
        occurrenceCount: adjustable ? 3 : 1,
        regularCents: amount,
        responsibility: adjustable
          ? { mode: 'CUSTOM_PERCENT', points: ['7000', '3000'] }
          : { mode: 'HALF' },
      },
      p_key: crypto.randomUUID(),
    });
    const recurrenceId = idOf(saved.data);
    const occurrence = await client
      .from('calendar_occurrences_read')
      .select('id,obligation_id,version')
      .eq('recurrence_id', recurrenceId)
      .eq('period', period + '-01')
      .single();
    expect(occurrence.error).toBeNull();
    const obligationId = z.uuid().parse(occurrence.data?.obligation_id);
    const obligation = await client
      .from('obligations_read')
      .select('version')
      .eq('id', obligationId)
      .single();
    expect(obligation.error).toBeNull();
    return {
      description,
      recurrenceId,
      obligationId,
      obligationVersion: z.number().int().positive().parse(obligation.data?.version),
      occurrenceId: z.uuid().parse(occurrence.data?.id),
      occurrenceVersion: z.number().int().positive().parse(occurrence.data?.version),
    };
  }
  return { suffix, accountId, due, period, target };
}

async function importSyntheticDebits(
  page: Page,
  accountId: string,
  lines: { date: string; description: string; amount: string }[],
) {
  await page.goto('/app/importacoes/nova');
  const form = page.getByRole('form', { name: 'Preparar importação de extrato' }).filter({
    visible: true,
  });
  await form.getByLabel('Conta do extrato').selectOption(accountId);
  await form.getByLabel('Formato do arquivo').selectOption('CSV');
  const csv = [
    'Data;Descrição;Valor',
    ...lines.map((row) => [formatCivil(row.date), row.description, '-' + row.amount].join(';')),
  ].join('\n');
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: 'extrato-sintetico.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page.getByLabel('Motivo da importação').filter({ visible: true }).fill('Extrato sintético');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}

async function recordSyntheticBankPayment(
  client: Client,
  accountId: string,
  target: Pick<
    BankReconciliationPayload['allocations'][number],
    'obligationId' | 'obligationVersion'
  >,
  amount: string,
  applied: string,
) {
  const source = await client
    .from('review_transactions_read')
    .select('id,version')
    .eq('account_id', accountId)
    .single();
  expect(source.error).toBeNull();
  const payload: BankReconciliationPayload = {
    transactionId: z.uuid().parse(source.data?.id),
    transactionVersion: z.number().int().positive().parse(source.data?.version),
    contributions: [amount, '0'],
    allocations: [
      {
        obligationId: target.obligationId,
        obligationVersion: target.obligationVersion,
        cents: applied,
        reportVersion: null,
      },
    ],
  };
  const result = parseResult(
    (await client.rpc('preview_bank_reconciliation', { p_payload: payload })).data,
    bankReconciliationPreviewSchema,
  );
  if (!result.ok) throw new Error('Prévia bancária sintética indisponível.');
  const id = idOf(
    (
      await client.rpc('record_bank_reconciliation', {
        p_payload: payload,
        p_preview: result.data,
        p_version: result.data.paymentVersion,
        p_key: crypto.randomUUID(),
        p_reason: 'Registrar alocação bancária sintética',
      })
    ).data,
  );
  return { id, preview: result.data };
}

test('US-08-02 @a11y: agrupa duas obrigações, associa o informe escolhido e conserva o excedente', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const fx = await bankFixture(client);
    const first = await fx.target('Primeira obrigação sintética', '40000');
    const second = await fx.target('Segunda obrigação sintética', '40000');
    const remainingTarget = await fx.target('Destino sintético do excedente', '10000');
    const debit = 'Saída agrupada sintética ' + fx.suffix;
    idOf(
      (
        await client.rpc('report_occurrence_payment', {
          p_id: first.occurrenceId,
          p_paid_on: fx.due,
          p_cents: '40000',
          p_version: first.occurrenceVersion,
          p_key: crypto.randomUUID(),
          p_reason: 'Informar pagamento sintético antes de conciliar',
        })
      ).data,
    );

    await page.setViewportSize({ width: 360, height: 800 });
    await importSyntheticDebits(page, fx.accountId, [
      { date: fx.due, description: debit, amount: '900,00' },
    ]);
    await page.goto('/app/conciliacao?periodo=' + fx.period);
    await page.getByRole('link', { name: 'Conferir pagamentos: ' + first.description }).click();
    const search = page.getByRole('form', { name: 'Buscar no histórico', exact: true });
    await search.getByLabel('Conta').selectOption(fx.accountId);
    await search.getByLabel('Descrição do movimento').fill(debit);
    await search.getByRole('button', { name: 'Buscar no histórico', exact: true }).click();
    await page.getByRole('radio', { name: debit, exact: true }).check();

    const allocation = page.getByRole('region', { name: 'Alocar pagamento' });
    await allocation.getByLabel('Valor aplicado em ' + first.description).fill('400,00');
    await allocation.getByRole('button', { name: 'Buscar obrigações', exact: true }).click();
    await allocation.getByLabel('Obrigações da competência').selectOption(second.obligationId);
    await allocation.getByRole('button', { name: 'Adicionar obrigação', exact: true }).click();
    await allocation.getByLabel('Valor aplicado em ' + second.description).fill('400,00');
    const report = allocation.getByLabel('Associar informe a ' + first.description);
    await expect(report).not.toBeChecked();
    await report.check();
    const contributions = allocation.getByLabel(/^Contribuição de /);
    await expect(contributions).toHaveCount(2);
    await contributions.nth(0).fill('900,00');
    await contributions.nth(1).fill('0,00');
    await allocation
      .getByLabel('Justificativa', { exact: true })
      .fill('Agrupamento sintético conferido');
    await allocation.getByRole('button', { name: 'Prévia da conciliação', exact: true }).click();

    const dialog = page.getByRole('dialog', { name: 'Confirmar conciliação' });
    await expect(dialog.getByRole('heading', { name: 'Confirmar conciliação' })).toBeFocused();
    await expect(dialog).toContainText(/R\$\s*100,00/);
    await expect(dialog).toContainText('Excedente sem alocação');
    await expect(dialog).toContainText('Efeito no acerto');
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Conciliação registrada.', { exact: true })).toBeVisible();
    await expect(page.evaluate(() => document.documentElement.scrollWidth)).resolves.toBe(360);

    const after = await client
      .from('calendar_occurrences_read')
      .select('id,paid_cents,reported_payment_id')
      .in('id', [first.occurrenceId, second.occurrenceId]);
    expect(after.error).toBeNull();
    expect(after.data?.map((row) => row.paid_cents)).toEqual(['40000', '40000']);
    const paymentId = z
      .uuid()
      .parse(after.data?.find((row) => row.id === first.occurrenceId)?.reported_payment_id);
    expect(
      after.data?.find((row) => row.id === second.occurrenceId)?.reported_payment_id,
    ).toBeNull();
    await page.getByRole('link', { name: 'Ver pagamento no acerto', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Detalhe do pagamento' })).toBeVisible();
    await expect(page).toHaveURL(new RegExp('/pagamentos/' + paymentId));
    await expect(page.getByText('Confirmado · Conciliação bancária')).toBeVisible();
    await expect(
      page.getByRole('link', { name: 'Histórico de pagamentos', exact: true }),
    ).toHaveAttribute('href', /[?&]tipo=reconciliation\.record(&|$)/);
    await expect(page.getByText('Excedente sem alocação', { exact: false }).first()).toBeVisible();

    await page.goto('/app/conciliacao?periodo=' + fx.period);
    await page
      .getByRole('link', { name: 'Conferir pagamentos: ' + remainingTarget.description })
      .click();
    await search.getByLabel('Conta').selectOption(fx.accountId);
    await search.getByLabel('Descrição do movimento').fill(debit);
    await search.getByRole('button', { name: 'Buscar no histórico', exact: true }).click();
    await page.getByRole('radio', { name: debit, exact: true }).check();
    await expect(
      page.getByRole('region', { name: 'Movimento' }).getByText('Valor disponível para conciliar'),
    ).toBeVisible();
    await expect(contributions.nth(0)).toHaveValue('900,00');
    await expect(contributions.nth(0)).toHaveAttribute('readonly');
    await expect(contributions.nth(1)).toHaveValue('0,00');
    await expect(contributions.nth(1)).toHaveAttribute('readonly');
    await allocation.getByLabel('Valor aplicado em ' + remainingTarget.description).fill('100,00');
    await allocation
      .getByLabel('Justificativa', { exact: true })
      .fill('Destinar excedente sintético');
    await allocation.getByRole('button', { name: 'Prévia da conciliação', exact: true }).click();
    await expect(dialog.getByText('Alocação mantida', { exact: true })).toHaveCount(2);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Conciliação registrada.', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Ver pagamento no acerto', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/pagamentos/' + paymentId));
    const final = await client
      .from('payments_read')
      .select('id,version,status')
      .eq('id', paymentId)
      .single();
    expect(final.data).toMatchObject({ id: paymentId, version: 3, status: 'CONFIRMED' });
    const retained = await client
      .from('calendar_occurrences_read')
      .select('reported_payment_id,reported_payment_version')
      .eq('id', first.occurrenceId)
      .single();
    expect(retained.data).toEqual({
      reported_payment_id: paymentId,
      reported_payment_version: 3,
    });
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s*900,00/)).toHaveCount(0);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-08-02 / CT-37,54: o último centavo e a mesma saída passam uma vez sob concorrência', async ({
  browser,
  page,
  context,
}) => {
  const a = await privateSession(context, 'A');
  const other = await browser.newContext();
  try {
    const b = await privateSession(other, 'B');
    const fx = await bankFixture(a);
    const target = await fx.target('Último centavo sintético', '1');
    const alternatives = [
      await fx.target('Alternativa sintética A', '1'),
      await fx.target('Alternativa sintética B', '1'),
    ];
    const names = ['Saída um sintética ' + fx.suffix, 'Saída dois sintética ' + fx.suffix];
    await importSyntheticDebits(page, fx.accountId, [
      { date: fx.due, description: names[0], amount: '0,01' },
      { date: civilBefore(91), description: names[1], amount: '0,01' },
    ]);

    const items = await a
      .from('review_transactions_read')
      .select('id,version')
      .eq('account_id', fx.accountId);
    expect(items.error).toBeNull();
    const movements = z
      .array(z.object({ id: z.uuid(), version: z.number().int().positive() }))
      .length(2)
      .parse(items.data);
    async function command(
      client: Client,
      movement: (typeof movements)[number],
      debt: typeof target,
      member: 'A' | 'B',
    ) {
      const payload: BankReconciliationPayload = {
        transactionId: movement.id,
        transactionVersion: movement.version,
        contributions: member === 'A' ? ['1', '0'] : ['0', '1'],
        allocations: [
          {
            obligationId: debt.obligationId,
            obligationVersion: debt.obligationVersion,
            cents: '1',
            reportVersion: null,
          },
        ],
      };
      const preview = parseResult(
        (await client.rpc('preview_bank_reconciliation', { p_payload: payload })).data,
        bankReconciliationPreviewSchema,
      );
      if (!preview.ok) throw new Error('Prévia concorrente sintética indisponível.');
      const input = {
        p_payload: payload,
        p_preview: preview.data,
        p_version: preview.data.paymentVersion,
        p_key: crypto.randomUUID(),
        p_reason: 'Confirmar concorrência sintética',
      };
      return async () =>
        parseResult((await client.rpc('record_bank_reconciliation', input)).data, identified);
    }
    const first = await Promise.all([
      command(a, movements[0], target, 'A'),
      command(b, movements[1], target, 'B'),
    ]);
    const recorded = await Promise.all(first.map((confirm) => confirm()));
    expect(recorded.filter((result) => result.ok)).toHaveLength(1);
    const won = recorded.findIndex((result) => result.ok);
    expect(await first[won]()).toEqual(recorded[won]);

    const remaining = movements[1 - won];
    const second = await Promise.all([
      command(a, remaining, alternatives[0], 'A'),
      command(b, remaining, alternatives[1], 'B'),
    ]);
    const reused = await Promise.all(second.map((confirm) => confirm()));
    expect(reused.filter((result) => result.ok)).toHaveLength(1);
    const payments = await a
      .from('payments_read')
      .select('transaction_id,status')
      .in(
        'transaction_id',
        movements.map(({ id }) => id),
      );
    expect(payments.error).toBeNull();
    expect(payments.data).toHaveLength(2);
    expect(payments.data?.map(({ status }) => status)).toEqual(['CONFIRMED', 'CONFIRMED']);
  } finally {
    await other.close();
    await clearFixtureMfa('A');
    await clearFixtureMfa('B');
  }
});

test('US-08-03 @a11y: reajuste de E02 preserva a previsão e o encargo de uma ocorrência', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const fx = await bankFixture(client, civilBefore(1));
    const target = await fx.target('Contrato reajustável sintético', '250000', true);
    const description = 'Desembolso sintético E02 ' + fx.suffix;
    await page.setViewportSize({ width: 360, height: 800 });
    await importSyntheticDebits(page, fx.accountId, [
      { date: fx.due, description, amount: '2680,00' },
    ]);
    const { id: paymentId, preview: opening } = await recordSyntheticBankPayment(
      client,
      fx.accountId,
      target,
      '268000',
      '250000',
    );
    expect(opening.pendingCents).toBe('18000');

    await page.goto('/app/acerto/pagamentos/' + paymentId + '?periodo=' + fx.period);
    const explanation = page.getByRole('link', {
      name: 'Explicar diferença em ' + target.description,
    });
    await explanation.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('button', { name: 'Explicar diferença', exact: true }).click();
    await expect(page.getByLabel('Tratamento da diferença')).toBeFocused();
    await page.getByLabel('Novo valor regular').fill('2625,00');
    await page.getByLabel('Aplicar reajuste às próximas ocorrências').check();

    await page.getByRole('button', { name: 'Adicionar ajuste', exact: true }).click();
    await page.getByLabel('Tipo de ajuste', { exact: true }).selectOption('LATE_FEE');
    await page.getByLabel('Valor do ajuste', { exact: true }).fill('55,00');
    await page.getByLabel('Rateio do ajuste', { exact: true }).selectOption('PERSONAL_A');
    const avoidable = page.getByLabel('Considerar custo evitável', { exact: true });
    await expect(avoidable).not.toBeChecked();
    await avoidable.check();
    await page
      .getByLabel('Justificativa do ajuste', { exact: true })
      .fill('Multa conferida no teste E02');
    await page.getByLabel('Valor do excedente a aplicar').fill('180,00');
    await page.getByLabel('Solicitar baixa integral').check();
    await page
      .getByLabel('Justificativa', { exact: true })
      .fill('Confirmar explicação sintética E02');
    await page.getByRole('button', { name: 'Prévia da diferença', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirmar explicação da diferença' });
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar explicação da diferença' }),
    ).toBeFocused();
    await expect(dialog).toContainText(/R\$\s*2\.625,00/);
    await expect(dialog).toContainText(/R\$\s*55,00/);
    await expect(dialog).toContainText(/R\$\s*1\.892,50/);
    await expect(dialog).toContainText(/R\$\s*787,50/);
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Explicação registrada.', { exact: true })).toBeVisible();
    await expect(page.evaluate(() => document.documentElement.scrollWidth)).resolves.toBe(360);

    const actual = parseResult(
      (
        await client.rpc('read_bank_difference', {
          p_payment_id: paymentId,
          p_obligation_id: target.obligationId,
        })
      ).data,
      bankDifferenceSchema,
    );
    if (!actual.ok) throw new Error('Explicação sintética E02 indisponível.');
    expect(actual.data).toMatchObject({
      originalCents: '250000',
      regularCents: '262500',
      adjustedDueCents: '268000',
      confirmedCents: '268000',
      remainingCents: '0',
      avoidableCents: '5500',
      unexplainedCents: '0',
      status: 'COMPLETE',
      paymentId,
    });
    const next = await client
      .from('calendar_occurrences_read')
      .select('expected_cents,adjusted_due_cents')
      .eq('recurrence_id', target.recurrenceId)
      .gt('period', fx.period + '-01')
      .order('period')
      .limit(1)
      .single();
    expect(next.error).toBeNull();
    expect(next.data).toEqual({ expected_cents: '262500', adjusted_due_cents: '262500' });
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s*2\.680,00/)).toHaveCount(0);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-08-03: desconto E03 preserva detalhe e responsabilidades da obrigação', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const fx = await bankFixture(client, civilBefore(1));
    const target = await fx.target('Internet sintética E03', '12000');
    await importSyntheticDebits(page, fx.accountId, [
      { date: fx.due, description: 'Internet com desconto ' + fx.suffix, amount: '115,00' },
    ]);
    const { id: paymentId } = await recordSyntheticBankPayment(
      client,
      fx.accountId,
      target,
      '11500',
      '11500',
    );
    const current = parseResult(
      (
        await client.rpc('read_bank_difference', {
          p_payment_id: paymentId,
          p_obligation_id: target.obligationId,
        })
      ).data,
      bankDifferenceSchema,
    );
    if (!current.ok) throw new Error('Saldo sintético E03 indisponível.');
    expect(current.data.remainingCents).toBe('500');
    const payload: BankDifferencePayload = {
      paymentId,
      paymentVersion: current.data.paymentVersion,
      obligationId: target.obligationId,
      obligationVersion: current.data.obligationVersion,
      explanationVersion: current.data.explanationVersion,
      decision: 'EXPLAIN',
      regularCents: null,
      future: null,
      adjustments: [
        {
          kind: 'DISCOUNT',
          signedCents: '-500',
          avoidable: false,
          reason: 'Desconto por acordo comprovado em teste sintético',
          policy: { mode: 'MATCH_REGULAR' },
          categoryId: null,
        },
      ],
      applyPendingCents: '0',
      settle: true,
    };
    const planned = parseResult(
      (await client.rpc('preview_bank_difference', { p_payload: payload })).data,
      bankDifferencePreviewSchema,
    );
    if (!planned.ok) throw new Error('Desconto sintético E03 indisponível.');
    idOf(
      (
        await client.rpc('record_bank_difference', {
          p_payload: payload,
          p_preview: planned.data,
          p_version: payload.explanationVersion,
          p_key: crypto.randomUUID(),
          p_reason: 'Confirmar desconto sintético de E03',
        })
      ).data,
    );

    await page.goto('/app/compromissos/' + target.obligationId + '?periodo=' + fx.period);
    await expect(page.getByText('Total', { exact: true })).toBeVisible();
    await expect(page.getByText(/R\$\s*115,00/).first()).toBeVisible();
    await expect(page.getByText(/R\$\s*57,50/).first()).toBeVisible();
    const calendar = await client
      .from('calendar_occurrences_read')
      .select('expected_cents,adjusted_due_cents,remaining_cents,calendar_payment_status')
      .eq('id', target.occurrenceId)
      .single();
    expect(calendar.error).toBeNull();
    expect(calendar.data).toEqual({
      expected_cents: '12000',
      adjusted_due_cents: '11500',
      remaining_cents: '0',
      calendar_payment_status: 'SETTLED',
    });
  } finally {
    await clearFixtureMfa();
  }
});
