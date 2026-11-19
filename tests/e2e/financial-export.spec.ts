import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Download, type Page, type Request } from '@playwright/test';
import Papa from 'papaparse';
import { z } from 'zod';
import { formatCivil, formatPeriod } from '../../src/domain/dates/civil';
import {
  exportDatasets,
  exportPageSchema,
  exportRequestSchema,
} from '../../src/domain/financial-export';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const exact = { exact: true };
const total = 53;
const formula = '=1+1';
const escaped = 'Café; "com recibo"';
const endpoint = '/api/reports/export';
const id = z.object({ id: z.uuid() });
const transaction = id.extend({
  version: z.number().int().positive(),
  description: z.string(),
  source: z.enum(['CSV', 'OFX', 'MANUAL']),
  status: z.enum(['POSTED', 'PENDING']),
  civil_date: z.string(),
  period: z.string(),
  direction: z.enum(['IN', 'OUT']),
  cents: z.string(),
  economic_type: z.string(),
  category_id: z.uuid().nullable(),
  confirmed_at: z.string().nullable(),
});

function command(p_reason: string) {
  return { p_version: 0, p_key: crypto.randomUUID(), p_reason };
}

function created(raw: { data: unknown; error: unknown }) {
  expect(raw.error).toBeNull();
  const result = parseResult(raw.data, id);
  if (!result.ok) throw new Error(`${result.code} · ${result.message}`);
  return result.data.id;
}

async function importStatement(
  page: Page,
  accountId: string,
  month: string,
  format: 'CSV' | 'OFX',
  buffer: Buffer,
) {
  await page.goto(`/app/importacoes/nova?periodo=${month}`);
  const form = page.getByRole('form', { name: 'Preparar importação de extrato', exact: true });
  await form.getByLabel('Conta do extrato', exact).selectOption(accountId);
  await form.getByLabel('Formato do arquivo', exact).selectOption(format);
  await form.getByLabel('Arquivo sintético', exact).setInputFiles({
    name: `extrato-exportacao-sintetica.${format.toLowerCase()}`,
    mimeType: format === 'CSV' ? 'text/csv' : 'application/x-ofx',
    buffer,
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page
    .getByLabel('Motivo da importação', exact)
    .fill('Importar extrato sintético para ensaio de exportação');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}

async function fixture(client: Client, page: Page) {
  const [member, earliest] = await Promise.all([
    client.from('my_membership').select('member_id').single(),
    client.from('transactions_read').select('period').order('period').limit(1).maybeSingle(),
  ]);
  expect(member.error).toBeNull();
  expect(earliest.error).toBeNull();
  const ownerId = z.uuid().parse(member.data?.member_id);
  // As duas competências antecedem os movimentos existentes mesmo após uma reexecução.
  const year = String(
    Math.min(2001, Number(earliest.data?.period?.slice(0, 4) ?? '2001')) - 1,
  ).padStart(4, '0');
  const month = `${year}-03`;
  const following = `${year}-04`;
  const token = crypto.randomUUID().slice(0, 8);
  const accountId = created(
    await client.rpc('create_manual_account', {
      p_payload: {
        name: `Banco para exportação ${token}`,
        type: 'BANK',
        ownership: 'INDIVIDUAL',
        ownerId,
      },
      ...command('Criar conta de teste exclusivamente sintética'),
    }),
  );
  const descriptions = [
    formula,
    escaped,
    ...Array.from(
      { length: total - 2 },
      (_, index) => `Lançamento sintético ${token} nº ${index + 1}`,
    ),
  ];
  const rows = descriptions.map(
    (text) => `${formatCivil(`${month}-10`)};"${text.replaceAll('"', '""')}";-12,34`,
  );
  rows.push(`${formatCivil(`${following}-01`)};Outro mês ${token};-16,00`);
  await importStatement(
    page,
    accountId,
    month,
    'CSV',
    Buffer.from(['Data;Descrição;Valor', ...rows].join('\n')),
  );
  return { accountId, ownerId, year, month, following, token };
}

async function snapshot(client: Client, accountId: string) {
  const [account, movements] = await Promise.all([
    client
      .from('accounts_read')
      .select('id,version,balance_cents,balance_date')
      .eq('id', accountId)
      .single(),
    client
      .from('transactions_read')
      .select(
        'id,version,description,source,status,civil_date,period,direction,cents,economic_type,category_id,confirmed_at',
      )
      .eq('account_id', accountId)
      .order('id'),
  ]);
  expect(account.error).toBeNull();
  expect(movements.error).toBeNull();
  return { account: account.data, rows: z.array(transaction).parse(movements.data) };
}

function isExport(request: Request) {
  return request.method() === 'POST' && new URL(request.url()).pathname === endpoint;
}

async function chooseCsv(page: Page, month: string) {
  await expect(
    page.getByRole('heading', { name: 'Exportação CSV', level: 1, exact: true }),
  ).toBeVisible();
  await page.getByLabel('Tipo de arquivo', exact).selectOption({ label: 'Lançamentos' });
  await page.getByLabel('Período inicial', exact).fill(formatPeriod(month));
  await page.getByLabel('Período final', exact).fill(formatPeriod(month));
  await page.getByLabel('Origem', exact).selectOption({ label: 'CSV' });
  await page.getByLabel('Situação', exact).selectOption({ label: 'Processado' });
  return page.getByRole('button', { name: 'Exportar CSV', exact: true });
}

async function readCsv(download: Download, month: string) {
  expect(download.suggestedFilename()).toBe(`lancamentos-${month}.csv`);
  expect(await download.failure()).toBeNull();
  const bytes = readFileSync(await download.path());
  expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(3));
  const parsed = Papa.parse<string[]>(text, { delimiter: ';', skipEmptyLines: true });
  expect(parsed.errors).toEqual([]);
  const [header, ...rows] = parsed.data;
  expect(header).toEqual(exportDatasets.TRANSACTIONS.columns);
  expect(rows).toHaveLength(total);
  for (const row of rows) expect(row).toHaveLength(header.length);
  return { text, header, rows };
}

test('US-10-05 / CT-41 e CT-50: baixa todas as páginas no filtro e protege o texto do CSV', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const client = await privateSession(context);
  try {
    const { accountId, ownerId, year, month, following, token } = await fixture(client, page);
    const ofx = readFileSync(new URL('../fixtures/statements/bank.ofx', import.meta.url), 'utf8')
      .replaceAll('202611', `${year}03`)
      .replaceAll('202612', `${year}04`)
      .replaceAll('synthetic-', `${token}-`);
    await importStatement(page, accountId, month, 'OFX', Buffer.from(ofx));
    created(
      await client.rpc('record_manual_entry', {
        p_payload: {
          accountId,
          date: `${month}-20`,
          description: `Lançamento manual pendente ${token}`,
          direction: 'OUT',
          cents: '1234',
          economicType: 'UNCLASSIFIED',
          payerId: ownerId,
          operatorId: null,
          categoryId: null,
          obligationId: null,
        },
        ...command('Registrar saída manual que fica fora do filtro'),
      }),
    );
    const before = await snapshot(client, accountId);
    const matching = before.rows.filter(
      (row) => row.period === `${month}-01` && row.source === 'CSV' && row.status === 'POSTED',
    );
    expect(matching).toHaveLength(total);
    expect(
      before.rows.filter((row) => row.period === `${following}-01` && row.source === 'CSV'),
    ).toHaveLength(1);
    expect(
      before.rows.filter(
        (row) => row.period === `${month}-01` && row.source === 'OFX' && row.status === 'POSTED',
      ),
    ).toHaveLength(2);
    expect(
      before.rows.filter(
        (row) =>
          row.period === `${month}-01` && row.source === 'MANUAL' && row.status === 'PENDING',
      ),
    ).toHaveLength(1);

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/app/relatorios?periodo=${following}&perspectiva=b`);
    await page.getByRole('link', { name: 'Exportar CSV', exact: true }).press('Enter');
    await expect(page).toHaveURL(new RegExp(`/app/relatorios/exportar\\?.*periodo=${following}`));
    const submit = await chooseCsv(page, month);
    const requests: Request[] = [];
    page.on('request', (request) => {
      if (isExport(request)) requests.push(request);
    });
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(submit).toBeDisabled();
    await expect(page.getByText('Mostre os valores para exportar o CSV.', exact)).toBeVisible();
    expect(requests).toHaveLength(0);
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).press('Enter');
    await expect(page.getByLabel('Origem', exact)).toHaveValue('CSV');
    await expect(page.getByLabel('Situação', exact)).toHaveValue('POSTED');
    await expect(page.getByLabel('Período inicial', exact)).toHaveValue(formatPeriod(month));
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);

    const ready = page.waitForEvent('download');
    await submit.press('Enter');
    const { text, header, rows } = await readCsv(await ready, month);
    await expect(page.getByText('CSV pronto.', exact)).toBeFocused();
    expect(requests).toHaveLength(2);
    const [first, second] = requests.map((request) =>
      exportRequestSchema.parse(request.postDataJSON()),
    );
    expect(first).toEqual({
      filters: {
        dataset: 'TRANSACTIONS',
        from: `${month}-01`,
        to: `${month}-01`,
        origin: 'CSV',
        status: 'POSTED',
      },
      cursor: null,
    });
    expect(second.filters).toEqual(first.filters);
    expect(second.cursor).not.toBeNull();
    const pages = await Promise.all(
      requests.map(async (request) => {
        const response = await request.response();
        if (!response) throw new Error('Resposta da página da exportação indisponível.');
        expect(response.status()).toBe(200);
        expect(response.headers()['cache-control']).toBe('private, no-store');
        const page = parseResult(await response.json(), exportPageSchema);
        if (!page.ok) throw new Error(page.message);
        return page.data;
      }),
    );
    expect(pages.map(({ rows }) => rows.length)).toEqual([50, 3]);
    expect(pages[0].next).toEqual(second.cursor);
    expect(pages[1].next).toBeNull();
    expect(pages[1].source).toEqual(pages[0].source);
    const column = (name: string) => header.indexOf(name);
    const ids = rows.map((row) => row[column('id')]);
    expect(new Set(ids)).toEqual(new Set(matching.map((row) => row.id)));
    expect(new Set(ids).size).toBe(total);
    const originals = new Map(matching.map((row) => [row.id, row]));
    for (const row of rows) {
      const source = transaction.parse(originals.get(row[column('id')]));
      expect(row[column('versao')]).toBe(String(source.version));
      expect(row[column('data_caixa')]).toBe(source.civil_date);
      expect(row[column('competencia')]).toBe(source.period);
      expect(row[column('origem')]).toBe(source.source);
      expect(row[column('situacao')]).toBe(source.status);
      expect(row[column('valor_centavos')]).toBe(source.cents);
      expect(row[column('descricao')]).toBe(
        source.description === formula ? `\u2019${formula}` : source.description,
      );
    }
    expect(text).toContain('"\u2019=1+1"');
    expect(text).toContain('"Café; ""com recibo"""');
    expect(await snapshot(client, accountId)).toEqual(before);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-10-05: cancelar a segunda página restaura o foco e não baixa arquivo parcial', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const client = await privateSession(context);
  try {
    const { accountId, month } = await fixture(client, page);
    const before = await snapshot(client, accountId);
    await page.goto(`/app/relatorios/exportar?periodo=${month}`);
    const submit = await chooseCsv(page, month);
    const downloads: Download[] = [];
    page.on('download', (download) => downloads.push(download));
    let release = () => {};
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(`**${endpoint}`, async (route) => {
      const request = exportRequestSchema.parse(route.request().postDataJSON());
      if (!request.cursor) return route.continue();
      await paused;
      // O navegador pode ter encerrado a requisição ao cancelar.
      await route.abort().catch(() => {});
    });
    try {
      const nextPage = page.waitForRequest(
        (request) =>
          isExport(request) && exportRequestSchema.parse(request.postDataJSON()).cursor !== null,
      );
      await submit.press('Enter');
      await nextPage;
      await expect(page.getByText(`Exportando 50 de ${total} registros`, exact)).toBeVisible();
      const cancel = page.getByRole('button', { name: 'Cancelar exportação', exact: true });
      await expect(cancel).toBeFocused();
      await cancel.press('Enter');
      await expect(page.getByText('Exportação cancelada.', exact)).toBeVisible();
      await expect(submit).toBeFocused();
      expect(downloads).toHaveLength(0);
    } finally {
      release();
      await page.unrouteAll({ behavior: 'wait' });
    }
    const ready = page.waitForEvent('download');
    await submit.press('Enter');
    await readCsv(await ready, month);
    expect(downloads).toHaveLength(1);
    expect(await snapshot(client, accountId)).toEqual(before);
  } finally {
    await clearFixtureMfa();
  }
});
