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
import {
  bankReconciliationReversalPreviewSchema,
  type BankReconciliationReversalPayload,
} from '../../src/domain/bank-reconciliation-reversal';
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
    const fx = await bankFixture(client, '2017-08-15');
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
    const choices = allocation.getByLabel('Obrigações da competência', { exact: true });
    await expect(choices).toBeEnabled();
    const option = choices.locator('option[value="' + second.obligationId + '"]');
    const pagination = allocation.getByRole('navigation', {
      name: 'Paginação · Obrigações da competência',
    });
    while ((await option.count()) === 0) {
      const currentPage = await pagination.locator('span').textContent();
      await pagination.getByRole('button', { name: 'Próxima página' }).click();
      await expect(pagination.locator('span')).not.toHaveText(currentPage ?? '');
    }
    await choices.selectOption(second.obligationId);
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

test('US-08-05 @a11y: devolve parte da alocação, reabre o informe e conserva a origem', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const fx = await bankFixture(client);
    const first = await fx.target('Obrigação sintética a revisar', '40000');
    const second = await fx.target('Obrigação sintética preservada', '40000');
    const choices = await Promise.all(
      [first, second].map(async (row) => {
        const reported = await client.rpc('report_occurrence_payment', {
          p_id: row.occurrenceId,
          p_paid_on: fx.due,
          p_cents: '40000',
          p_version: row.occurrenceVersion,
          p_key: crypto.randomUUID(),
          p_reason: 'Informar pagamento sintético antes da reversão',
        });
        expect(reported.error).toBeNull();
        idOf(reported.data);
        const currentReport = await client
          .from('calendar_occurrences_read')
          .select('reported_version')
          .eq('id', row.occurrenceId)
          .single();
        expect(currentReport.error).toBeNull();
        return {
          obligationId: row.obligationId,
          obligationVersion: row.obligationVersion,
          reportVersion: z.number().int().positive().parse(currentReport.data?.reported_version),
          cents: '40000',
        };
      }),
    );
    await page.setViewportSize({ width: 360, height: 800 });
    await importSyntheticDebits(page, fx.accountId, [
      { date: fx.due, description: 'Saída sintética a revisar ' + fx.suffix, amount: '800,00' },
    ]);
    const source = await client
      .from('review_transactions_read')
      .select('id,version')
      .eq('account_id', fx.accountId)
      .single();
    const movement = z
      .object({ id: z.uuid(), version: z.number().int().positive() })
      .parse(source.data);
    const apply: BankReconciliationPayload = {
      transactionId: movement.id,
      transactionVersion: movement.version,
      contributions: ['80000', '0'],
      allocations: choices,
    };
    const preview = parseResult(
      (await client.rpc('preview_bank_reconciliation', { p_payload: apply })).data,
      bankReconciliationPreviewSchema,
    );
    if (!preview.ok) throw new Error('Prévia sintética da alocação indisponível. ' + preview.code);
    const paymentId = idOf(
      (
        await client.rpc('record_bank_reconciliation', {
          p_payload: apply,
          p_preview: preview.data,
          p_version: preview.data.paymentVersion,
          p_key: crypto.randomUUID(),
          p_reason: 'Alocação sintética de dois informes',
        })
      ).data,
    );

    await page.goto(`/app/acerto/pagamentos/${paymentId}?periodo=${fx.period}`);
    const evidence = page.getByRole('region', { name: 'Comprovantes', exact: true });
    await evidence.getByLabel('Arquivo do comprovante', { exact: true }).setInputFiles({
      name: 'prova-sintetica.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aTokAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await evidence.getByRole('button', { name: 'Anexar comprovante', exact: true }).click();
    await expect(evidence.getByText('Comprovante anexado.', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Revisar conciliação' }).focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Desfazer conciliação bancária' }),
    ).toBeVisible();
    await page.getByLabel('Desfazer em ' + first.description, { exact: true }).check();
    await expect(
      page.getByLabel('Desfazer em ' + second.description, { exact: true }),
    ).not.toBeChecked();
    await page
      .getByLabel('Valor a desfazer em ' + first.description, { exact: true })
      .fill('150,00');
    await page.getByLabel('Data contábil do ajuste').fill(formatCivil(civilBefore(30)));
    const reason = 'Corrigir apenas uma parte da conciliação sintética';
    await page.getByLabel('Justificativa', { exact: true }).fill(reason);
    await page.getByRole('button', { name: 'Prévia da reversão', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirmar reversão de conciliação' });
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar reversão de conciliação' }),
    ).toBeFocused();
    await expect(dialog).toContainText('Excedente devolvido ao movimento');
    await expect(dialog).toContainText(/R\$\s*150,00/);
    await expect(dialog).toContainText(/R\$\s*75,00/);
    await expect(dialog).toContainText('Informe liberado');
    await expect(dialog).toContainText('Informe mantido');
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Reversão registrada.', { exact: true })).toBeVisible();
    await expect(page.evaluate(() => document.documentElement.scrollWidth)).resolves.toBe(360);

    const rows = await client
      .from('calendar_occurrences_read')
      .select('id,paid_cents,reported_payment_id,reported_payment_version')
      .in('id', [first.occurrenceId, second.occurrenceId]);
    expect(rows.error).toBeNull();
    expect(rows.data).toEqual(
      expect.arrayContaining([
        {
          id: first.occurrenceId,
          paid_cents: '25000',
          reported_payment_id: null,
          reported_payment_version: null,
        },
        {
          id: second.occurrenceId,
          paid_cents: '40000',
          reported_payment_id: paymentId,
          reported_payment_version: 3,
        },
      ]),
    );
    const updated = await client
      .from('payments_read')
      .select('transaction_id,bank_paid_on,posting_date,status,version')
      .eq('id', paymentId)
      .single();
    expect(updated.data).toEqual({
      transaction_id: movement.id,
      bank_paid_on: fx.due,
      posting_date: civilBefore(30),
      status: 'CONFIRMED',
      version: 3,
    });
    await page.goto(`/app/acerto/pagamentos/${paymentId}?periodo=${fx.period}&ocultar=1`);
    await expect(page.getByTestId('payment-summary')).toContainText(formatCivil(fx.due));
    await expect(page.getByTestId('payment-summary')).toContainText(formatCivil(civilBefore(30)));
    await page.getByRole('link', { name: 'Ver reversão de conciliação' }).click();
    await expect(
      page.getByRole('heading', { name: 'Conciliação bancária revertida' }),
    ).toBeVisible();
    await expect(page.getByText(reason, { exact: false })).toBeVisible();
    await expect(page.getByText(/R\$\s*(150|75),00/)).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Ver registro original' })).toBeVisible();
    await page.getByRole('link', { name: 'Ver pagamento e comprovantes' }).click();
    await expect(page).toHaveURL(new RegExp(`/pagamentos/${paymentId}.*ocultar=1`));
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await expect(
      evidence.getByRole('button', { name: 'Baixar prova-sintetica.png' }),
    ).toBeVisible();

    const full: BankReconciliationReversalPayload = {
      paymentId,
      paymentVersion: 3,
      postingDate: civilBefore(30),
      allocations: [
        { obligationId: first.obligationId, cents: '25000' },
        { obligationId: second.obligationId, cents: '40000' },
      ],
    };
    const remaining = parseResult(
      (await client.rpc('preview_bank_reconciliation_reversal', { p_payload: full })).data,
      bankReconciliationReversalPreviewSchema,
    );
    if (!remaining.ok) throw new Error('Prévia sintética integral indisponível.');
    idOf(
      (
        await client.rpc('record_bank_reconciliation_reversal', {
          p_payload: full,
          p_preview: remaining.data,
          p_version: full.paymentVersion,
          p_key: crypto.randomUUID(),
          p_reason: 'Desfazer as duas alocações restantes',
        })
      ).data,
    );
    await page.reload();
    await expect(page.getByText('Revertido · Conciliação bancária')).toBeVisible();
    await expect(evidence.getByRole('button', { name: 'Anexar comprovante' })).toHaveCount(0);
    const downloaded = page.waitForEvent('download');
    await evidence.getByRole('button', { name: 'Baixar prova-sintetica.png' }).click();
    expect((await downloaded).suggestedFilename()).toBe('prova-sintetica.png');
  } finally {
    await clearFixtureMfa();
  }
});

test('US-08-05 / CT-44: reverte uma vez sob concorrência e reaplica na mesma identidade', async ({
  browser,
  page,
  context,
}) => {
  const actor = await privateSession(context, 'A');
  const other = await browser.newContext();
  try {
    const secondActor = await privateSession(other, 'B');
    const fx = await bankFixture(actor);
    const target = await fx.target('Reversão concorrente sintética', '101');
    await importSyntheticDebits(page, fx.accountId, [
      { date: fx.due, description: 'Saída sintética a devolver ' + fx.suffix, amount: '1,01' },
    ]);
    const { id, preview: original } = await recordSyntheticBankPayment(
      actor,
      fx.accountId,
      target,
      '101',
      '101',
    );
    const payload: BankReconciliationReversalPayload = {
      paymentId: id,
      paymentVersion: 1,
      postingDate: fx.due,
      allocations: [{ obligationId: target.obligationId, cents: '101' }],
    };
    async function command(member: Client) {
      const result = parseResult(
        (await member.rpc('preview_bank_reconciliation_reversal', { p_payload: payload })).data,
        bankReconciliationReversalPreviewSchema,
      );
      if (!result.ok) throw new Error('Prévia concorrente de reversão indisponível.');
      expect(result.data).toMatchObject({
        resultStatus: 'REVERSED',
        pendingAfterCents: '101',
        creditsAfter: ['0', '0'],
      });
      const input = {
        p_payload: payload,
        p_preview: result.data,
        p_version: payload.paymentVersion,
        p_key: crypto.randomUUID(),
        p_reason: 'Desfazer uma vez o pagamento sintético',
      };
      return async () =>
        parseResult(
          (await member.rpc('record_bank_reconciliation_reversal', input)).data,
          identified,
        );
    }
    const commands = await Promise.all([command(actor), command(secondActor)]);
    const results = await Promise.all(commands.map((confirm) => confirm()));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const won = results.findIndex((result) => result.ok);
    expect(results[1 - won]).toMatchObject({ ok: false, code: 'VERSION_CONFLICT' });
    expect(await commands[won]()).toEqual(results[won]);

    await page.goto(`/app/conciliacao/${target.obligationId}?periodo=${fx.period}`);
    const search = page.getByRole('form', { name: 'Buscar no histórico', exact: true });
    await search.getByLabel('Conta').selectOption(fx.accountId);
    await search
      .getByLabel('Descrição do movimento')
      .fill('Saída sintética a devolver ' + fx.suffix);
    await search.getByRole('button', { name: 'Buscar no histórico', exact: true }).click();
    await page
      .getByRole('radio', { name: 'Saída sintética a devolver ' + fx.suffix, exact: true })
      .check();
    const contributions = page
      .getByRole('region', { name: 'Alocar pagamento' })
      .getByLabel(/^Contribuição de /);
    await expect(contributions.nth(0)).toHaveValue('1,01');
    await expect(contributions.nth(0)).toHaveAttribute('readonly');
    await expect(contributions.nth(1)).toHaveValue('0,00');
    await expect(contributions.nth(1)).toHaveAttribute('readonly');

    const reopened = await actor
      .from('obligations_read')
      .select('version')
      .eq('id', target.obligationId)
      .single();
    const reapplied = await recordSyntheticBankPayment(
      actor,
      fx.accountId,
      { ...target, obligationVersion: z.number().int().positive().parse(reopened.data?.version) },
      '101',
      '101',
    );
    expect(reapplied.id).toBe(id);
    expect(reapplied.preview.transactionId).toBe(original.transactionId);
    expect(reapplied.preview.paymentVersion).toBe(2);
    const history = await actor
      .from('audit_events')
      .select('action,reverses')
      .eq('entity_id', id)
      .in('action', ['reconciliation.record', 'reconciliation.reverse']);
    expect(history.error).toBeNull();
    expect(history.data?.map(({ action }) => action).sort()).toEqual([
      'reconciliation.record',
      'reconciliation.record',
      'reconciliation.reverse',
    ]);
    expect(
      history.data?.find(({ action }) => action === 'reconciliation.reverse')?.reverses,
    ).toBeTruthy();
  } finally {
    await other.close();
    await clearFixtureMfa('A');
    await clearFixtureMfa('B');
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
