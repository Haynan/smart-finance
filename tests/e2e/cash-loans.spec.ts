import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { formatCivil } from '../../src/domain/dates/civil';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const base = '/app/compromissos/terceiros';
const idResult = z.object({ id: z.uuid() });
const exact = { exact: true };

async function unusedReceiptDate(client: Client) {
  const date = new Date();
  date.setUTCDate(12);
  date.setUTCMonth(date.getUTCMonth() - 3);
  for (let attempt = 0; attempt < 24; attempt++) {
    const civil = date.toISOString().slice(0, 10);
    const result = await client
      .from('review_transactions_read')
      .select('id', { count: 'exact', head: true })
      .eq('period', civil.slice(0, 7) + '-01')
      .eq('direction', 'IN');
    expect(result.error).toBeNull();
    if (result.count === 0) return civil;
    date.setUTCMonth(date.getUTCMonth() - 1);
  }
  throw new Error('Competência sintética sem entradas indisponível.');
}

async function incomeFixture(client: Client, period: string) {
  const { data: members, error } = await client
    .from('household_members')
    .select('id')
    .eq('active', true)
    .order('member_order');
  expect(error).toBeNull();
  expect(members).toHaveLength(2);
  for (const [index, member] of members!.entries()) {
    const current = await client
      .from('income_periods_read')
      .select('version')
      .eq('member_id', member.id)
      .eq('period', period)
      .maybeSingle();
    expect(current.error).toBeNull();
    const saved = await client.rpc('set_income_period', {
      p_member: member.id,
      p_period: period,
      p_cents: index === 0 ? '700000' : '300000',
      p_version: current.data?.version ?? 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Renda sintética para validar empréstimo',
      p_confirmed: true,
    });
    expect(saved.error).toBeNull();
    expect(saved.data).toMatchObject({ ok: true });
  }
  const basis = await client.rpc('read_income_basis', { p_period: period });
  expect(basis.error).toBeNull();
  expect(basis.data).toMatchObject({ status: 'confirmed', weights: ['700000', '300000'] });
  return basis.data;
}

async function bankFixture(client: Client, suffix: string, receiptDate: string) {
  const membership = await client.from('my_membership').select('member_id').single();
  expect(membership.error).toBeNull();
  const name = 'Banco sintético ' + suffix;
  const account = await client.rpc('create_manual_account', {
    p_payload: {
      name,
      type: 'BANK',
      ownership: 'INDIVIDUAL',
      ownerId: z.uuid().parse(membership.data?.member_id),
    },
    p_key: crypto.randomUUID(),
    p_version: 0,
    p_reason: 'Conta local isolada para teste de empréstimo',
  });
  const saved = parseResult(account.data, idResult);
  if (!saved.ok) throw new Error('Conta bancária sintética indisponível.');
  const pending = 'Entrada bancária pendente ' + suffix;
  const entry = await client.rpc('record_manual_entry', {
    p_payload: {
      accountId: saved.data.id,
      date: receiptDate,
      description: pending,
      direction: 'IN',
      cents: '150001',
      economicType: 'LOAN_RECEIPT',
      categoryId: null,
      operatorId: null,
      payerId: null,
      obligationId: null,
    },
    p_key: crypto.randomUUID(),
    p_version: 0,
    p_reason: 'Entrada bancária sintética ainda não confirmada',
  });
  expect(entry.error).toBeNull();
  expect(entry.data).toMatchObject({ ok: true });
  return { id: saved.data.id, name, pending };
}

async function importReceipt(page: Page, accountId: string, date: string, description: string) {
  await page.goto('/app/importacoes/nova');
  const form = page.getByRole('form', { name: 'Preparar importação de extrato' }).filter({
    visible: true,
  });
  await form.getByLabel('Conta do extrato').selectOption(accountId);
  await form.getByLabel('Formato do arquivo').selectOption('CSV');
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: 'credito-sintetico.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      ['Data;Descrição;Valor', [formatCivil(date), description, '1200,00'].join(';')].join('\n'),
    ),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page
    .getByLabel('Motivo da importação')
    .filter({ visible: true })
    .fill('Entrada sempre sintética');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}

async function openWizard(page: Page, period: string, description: string, contract: string) {
  await page.goto(base + '?periodo=' + period);
  await expect(
    page.getByRole('heading', { name: 'Compromissos com terceiros', exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Novo empréstimo', exact: true }).click();
  await page.getByLabel('Descrição', exact).fill(description);
  await page.getByLabel('Credor', exact).selectOption('NEW');
  await page.getByLabel('Nome do credor', exact).fill('Credor ' + description);
  await page.getByLabel('Data do contrato', exact).fill(contract);
}

async function readLoanObligations(client: Client, description: string) {
  const result = await client
    .from('obligations_read')
    .select('due_date,period,total')
    .eq('description', description)
    .order('due_date');
  expect(result.error).toBeNull();
  return result.data;
}

function expectedObligations(dates: string[], total: string) {
  return dates.map((due_date) => ({ due_date, period: due_date.slice(0, 7) + '-01', total }));
}

async function openReview(page: Page) {
  const trigger = page.getByRole('button', { name: 'Prévia do empréstimo', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByRole('heading', { name: 'Confirmar empréstimo', exact: true }),
  ).toBeFocused();
  return { trigger, dialog };
}

async function confirmLoan(page: Page) {
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByText('Empréstimo registrado.', exact)).toBeFocused();
  await page.getByRole('link', { name: 'Ver empréstimo', exact: true }).click();
}

test('US-09-01 @a11y: confirma entrada CSV única, seis parcelas e renda 70/30 intacta', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const description = 'Empréstimo novo ' + suffix;
    const receiptName = 'Crédito de empréstimo ' + suffix;
    const date = await unusedReceiptDate(client);
    const period = date.slice(0, 7);
    const incomePeriod = period + '-01';
    const incomeBefore = await incomeFixture(client, incomePeriod);
    const bank = await bankFixture(client, suffix, date);
    await importReceipt(page, bank.id, date, receiptName);
    const readMovements = () =>
      client
        .from('review_transactions_read')
        .select(
          'id,description,source,economic_type,direction,status,civil_date,source_date_raw,cents,original_cents,original_currency',
        )
        .eq('account_id', bank.id)
        .order('description');
    const imported = await readMovements();
    expect(imported.error).toBeNull();
    expect(imported.data).toHaveLength(2);
    expect(imported.data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          description: receiptName,
          source: 'CSV',
          status: 'POSTED',
          direction: 'IN',
          cents: '120000',
        }),
        expect.objectContaining({
          description: bank.pending,
          source: 'MANUAL',
          status: 'PENDING',
          direction: 'IN',
        }),
      ]),
    );

    await page.setViewportSize({ width: 360, height: 800 });
    await openWizard(page, period, description, formatCivil(date));
    await page.getByLabel('Origem do empréstimo', exact).selectOption('NEW');
    await page
      .getByLabel('Competência do recebimento', exact)
      .fill(period.slice(5) + '/' + period.slice(0, 4));
    await page.getByRole('button', { name: 'Buscar entradas', exact: true }).click();
    const receipt = page.getByRole('radio', { name: receiptName, exact: true });
    await expect(receipt).toBeVisible();
    await expect(receipt).not.toBeChecked();
    await expect(page.getByRole('radio', { name: bank.pending, exact: true })).toHaveCount(0);
    await receipt.focus();
    await page.keyboard.press('Space');
    await expect(receipt).toBeChecked();
    const next = page.getByRole('button', { name: 'Continuar', exact: true });
    await next.click();
    await expect(
      page.getByRole('heading', { name: 'Valores e parcelas', exact: true }),
    ).toBeFocused();
    await page.getByLabel('Principal recebido', exact).fill('1.200,00');
    await page.getByLabel('Encargos manuais', exact).fill('0,00');
    await page.getByLabel('Total a devolver', exact).fill('1.200,00');
    await page.getByLabel('Primeiro vencimento', exact).fill('10/12/2064');
    await page.getByLabel('Número de parcelas', exact).fill('6');
    await next.click();
    await expect(
      page.getByRole('heading', { name: 'Responsabilidade e revisão', exact: true }),
    ).toBeFocused();
    await page.getByLabel('Responsabilidade', exact).selectOption('INCOME_RATIO');
    await page.getByLabel('Justificativa', exact).fill('Confirmação sintética do recebimento');

    const { trigger, dialog } = await openReview(page);
    await expect(dialog).toContainText(bank.name);
    await expect(dialog).toContainText('10/05/2065');
    await expect(dialog).toContainText(/R\$\s*1\.200,00/);
    await expect(dialog).toContainText(/R\$\s*840,00/);
    await expect(dialog).toContainText(/R\$\s*360,00/);
    const preview = dialog.getByRole('list', { name: 'Parcelas previstas', exact: true });
    await expect(preview.getByRole('listitem')).toHaveCount(6);
    await expect(preview.getByRole('listitem').first()).toContainText('10/12/2064');
    await expect(preview.getByRole('listitem').first()).toContainText(/R\$\s*200,00/);
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(dialog).toHaveCount(0);
    await expect(await readLoanObligations(client, description)).toEqual([]);

    await trigger.press('Enter');
    await expect(dialog).toBeVisible();
    await confirmLoan(page);
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    await expect(
      page.getByRole('list', { name: 'Parcelas', exact: true }).getByRole('listitem'),
    ).toHaveCount(6);
    const schedule = [
      '2064-12-10',
      '2065-01-10',
      '2065-02-10',
      '2065-03-10',
      '2065-04-10',
      '2065-05-10',
    ];
    expect(await readLoanObligations(client, description)).toEqual(
      expectedObligations(schedule, '20000'),
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );

    const [after, income] = await Promise.all([
      readMovements(),
      client.rpc('read_income_basis', { p_period: incomePeriod }),
    ]);
    expect(after.error).toBeNull();
    expect(after.data).toEqual(
      imported.data!.map((row) =>
        row.description === receiptName ? { ...row, economic_type: 'LOAN_RECEIPT' } : row,
      ),
    );
    expect(income.error).toBeNull();
    expect(income.data).toEqual(incomeBefore);

    await page.getByRole('link', { name: 'Parcela 1 de 6', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Parcela de empréstimo', exact: true }),
    ).toBeVisible();
    await expect(page.getByText(/Base do financiamento/)).toBeVisible();
    await expect(page.getByRole('link', { name: 'Registrar movimento desta compra' })).toHaveCount(
      0,
    );
    await expect(page.getByRole('region', { name: 'Comprovantes', exact: true })).toBeVisible();
  } finally {
    await clearFixtureMfa();
  }
});

test('US-09-01 / CT-55 @a11y: implanta quatro parcelas abertas e conserva histórico sem nova entrada', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const description = 'Saldo anterior ' + crypto.randomUUID().slice(0, 8);
    const readReceipts = () =>
      client
        .from('review_transactions_read')
        .select('id,civil_date,source,economic_type,cents')
        .eq('direction', 'IN')
        .gte('civil_date', '2017-10-01')
        .lte('civil_date', '2018-04-30')
        .order('id');
    const before = await readReceipts();
    expect(before.error).toBeNull();

    await page.setViewportSize({ width: 360, height: 800 });
    await openWizard(page, '2018-01', description, '31/10/2017');
    await page.getByLabel('Origem do empréstimo', exact).selectOption('OPENING');
    await page.getByLabel('Data de referência do saldo', exact).fill('01/01/2018');
    const next = page.getByRole('button', { name: 'Continuar', exact: true });
    await next.click();
    const outstanding = page.getByLabel('Saldo remanescente', exact);
    await outstanding.fill('1.600,00');
    await page.getByLabel('Parcelas já pagas', exact).fill('2');
    await page.getByLabel('Valor já pago', exact).fill('800,00');
    await page.getByLabel('Próximo vencimento', exact).fill('31/01/2018');
    await page.getByLabel('Parcelas restantes', exact).fill('4');
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(outstanding).toHaveCount(0);
    await expect(page.getByLabel('Valor já pago', exact)).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        Array.from(document.querySelectorAll('input'), (input) => input.value),
      ),
    ).not.toContain('1.600,00');
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await expect(outstanding).toHaveValue('1.600,00');
    await expect(page.getByLabel('Valor já pago', exact)).toHaveValue('800,00');
    await next.click();
    await page.getByLabel('Responsabilidade', exact).selectOption('HALF');
    await page.getByLabel('Justificativa', exact).fill('Implantação sintética do saldo anterior');

    const { dialog } = await openReview(page);
    await expect(dialog).toContainText('Histórico anterior ao sistema');
    await expect(dialog).toContainText('Composição do saldo a confirmar');
    const schedule = ['2018-01-31', '2018-02-28', '2018-03-31', '2018-04-30'];
    const rows = dialog
      .getByRole('list', { name: 'Parcelas previstas', exact: true })
      .getByRole('listitem');
    await expect(rows).toHaveCount(4);
    for (const [index, dueDate] of schedule.entries()) {
      await expect(rows.nth(index)).toContainText(formatCivil(dueDate));
      await expect(rows.nth(index)).toContainText(/R\$\s*400,00/);
    }
    await confirmLoan(page);
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    await expect(page.getByRole('main')).toContainText(/R\$\s*1\.600,00/);
    await expect(page.getByRole('main')).toContainText(/R\$\s*800,00/);
    await expect(
      page.getByRole('list', { name: 'Parcelas', exact: true }).getByRole('listitem'),
    ).toHaveCount(4);
    expect(await readLoanObligations(client, description)).toEqual(
      expectedObligations(schedule, '40000'),
    );
    const after = await readReceipts();
    expect(after.error).toBeNull();
    expect(after.data).toEqual(before.data);

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s*(?:1\.600,00|800,00|400,00)/)).toHaveCount(0);
  } finally {
    await clearFixtureMfa();
  }
});
