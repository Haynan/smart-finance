import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, release } from 'node:os';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { clearFixtureMfa, privateSession } from '../e2e/local-auth';

const period = '2049-03';
const query = `?periodo=${period}`;
const collection = '/app/lancamentos' + query;
const transactionsApi = '/api/transactions' + query;
const reports = '/app/relatorios' + query;
const calendar = '/app/compromissos/calendario' + query;
const accountId = '20490000-0000-4000-8000-000000000001';
const category = 'Perf 2049 - Mercado';
const payment = 'Perf 2049 - Pagamento conhecido';
const caption = 'Lançamentos por data de caixa';
const samplesPerPage = 5;
const maxDocumentBytes = 1024 * 1024;
const exact = { exact: true };

const require = createRequire(import.meta.url);
const webVitals = readFileSync(require.resolve('next/dist/compiled/web-vitals'), 'utf8');

type Metric = 'LCP' | 'INP' | 'CLS';
type Vitals = Record<Metric, number>;
type Probe = Window & { labVitals?: Partial<Vitals> };

function summarize(numbers: number[]) {
  const sorted = numbers.toSorted((a, b) => a - b);
  return { min: sorted[0], mediana: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) };
}

async function checkLayout(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(result.violations.map(({ id, nodes }) => ({ id, elements: nodes.length }))).toEqual([]);
}

async function measurePage(page: Page, path: string, title: string) {
  const response = await page.goto(path);
  if (!response) throw new Error('Resposta HTML indisponível.');
  expect(response.status()).toBe(200);
  expect(response.headers()['content-type']).toContain('text/html');
  expect(response.headers()['cache-control']).toMatch(/private.*no-store/);
  const htmlBytes = (await response.body()).byteLength;
  expect(htmlBytes).toBeLessThan(maxDocumentBytes);
  await expect(page.getByRole('heading', { name: title, level: 1, exact: true })).toBeVisible();
  const hide = page.getByRole('button', { name: 'Ocultar valores', exact: true });
  await hide.focus();
  await expect(hide).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Mostrar valores', exact: true })).toBeFocused();

  await expect
    .poll(() =>
      page.evaluate(() => {
        const { LCP, INP, CLS } = (window as Probe).labVitals ?? {};
        return [LCP, INP, CLS].every(Number.isFinite);
      }),
    )
    .toBe(true);

  return { htmlBytes, ...(await page.evaluate(() => (window as Probe).labVitals as Vitals)) };
}

async function readMovements(page: Page, path: string) {
  const response = await page.request.get(path);
  expect(response.status()).toBe(200);
  expect(response.headers()['cache-control']).toMatch(/private.*no-store/);
  const body = await response.body();
  const result = JSON.parse(body.toString()) as {
    ok: boolean;
    rows: { id: string; accountId: string; description: string }[];
    page: number;
    pageSize: number;
    count: number;
  };
  expect(result.ok).toBe(true);
  expect(result.pageSize).toBe(50);
  expect(result.rows).toHaveLength(50);
  return { ...result, bytes: body.byteLength };
}

test('US-11-04: jornadas críticas e Web Vitals locais com 50 mil movimentos sintéticos', async ({
  page,
  context,
  browser,
}, testInfo) => {
  test.setTimeout(240_000);
  const member = testInfo.project.name === 'mobile' ? 'B' : 'A';
  const appOrigin = testInfo.project.use.baseURL!;
  const allowedOrigins = new Set([appOrigin, 'http://127.0.0.1:55321']);
  let blockedRequests = 0;
  await context.route('**/*', (route) => {
    if (allowedOrigins.has(new URL(route.request().url()).origin)) return route.continue();
    blockedRequests++;
    return route.abort();
  });
  await context.addInitScript({
    content: `(() => {
      const module = { exports: {} };
      const __dirname = '';
      ${webVitals}
      window.labVitals = {};
      const capture = ({ name, value }) => { window.labVitals[name] = value; };
      module.exports.onLCP(capture, { reportAllChanges: true });
      module.exports.onINP(capture, { reportAllChanges: true, durationThreshold: 16 });
      module.exports.onCLS(capture, { reportAllChanges: true });
    })()`,
  });

  try {
    const client = await privateSession(context, member);
    const [target, accounts, recurrences, purchases, first, next, filtered, april] =
      await Promise.all([
        client
          .from('obligations_read')
          .select('id')
          .eq('period', `${period}-01`)
          .eq('description', 'Perf 2049 - Alvo de conciliação')
          .single(),
        client
          .from('accounts_read')
          .select('id', { count: 'exact', head: true })
          .like('name', 'Perf 2049 - %'),
        client
          .from('recurrences_read')
          .select('id', { count: 'exact', head: true })
          .like('description', 'Perf 2049 - %'),
        client
          .from('obligations_read')
          .select('id', { count: 'exact', head: true })
          .like('description', 'Perf 2049 - Compra parcelada %')
          .eq('period', `${period}-01`),
        readMovements(page, transactionsApi),
        readMovements(page, `${transactionsApi}&pagina=2`),
        readMovements(page, `${transactionsApi}&conta=${accountId}`),
        readMovements(page, '/api/transactions?periodo=2049-04'),
      ]);

    expect(target.error).toBeNull();
    expect(accounts.error).toBeNull();
    expect(recurrences.error).toBeNull();
    expect(purchases.error).toBeNull();
    expect([accounts.count, recurrences.count, purchases.count]).toEqual([20, 100, 50]);
    expect([first.count, next.count, april.count]).toEqual([45_000, 45_000, 5_000]);
    expect([first.page, next.page]).toEqual([1, 2]);
    expect(new Set([...first.rows, ...next.rows].map(({ id }) => id)).size).toBe(100);
    expect(filtered.count).toBeLessThan(first.count);
    expect(filtered.rows.every((row) => row.accountId === accountId)).toBe(true);

    const reconciliation = `/app/conciliacao/${target.data!.id}${query}`;
    const routes = [
      ['/app' + query, 'Visão geral'],
      [collection, 'Lançamentos'],
      [reconciliation, 'Conferir pagamentos'],
      [reports, 'Relatórios'],
      ['/app/acerto' + query, 'Acerto do casal'],
      [calendar, 'Calendário'],
    ] as const;

    console.log(
      JSON.stringify({
        tipo: 'laboratorio',
        navegador: browser.version(),
        sistema: process.platform,
        versaoSistema: release(),
        processadoresDisponiveis: availableParallelism(),
        viewport: page.viewportSize(),
        integrante: member,
        cacheHttpNavegador: 'desligado por interceptação',
        rede: 'loopback sem throttling',
        navegacao: 'documento em processo aquecido',
        interacaoMedida: 'Enter em Ocultar valores',
        jsonBytesDecodificados: {
          pagina1: first.bytes,
          pagina2: next.bytes,
          filtrada: filtered.bytes,
          abril: april.bytes,
        },
      }),
    );

    for (const [path, title] of routes) {
      const samples = [];
      const repeat = path === collection || title === 'Visão geral' ? samplesPerPage : 1;
      for (let sample = 0; sample < repeat; sample++)
        samples.push(await measurePage(page, path, title));

      const flight = await page.request.get(path + '&_rsc=', { headers: { RSC: '1' } });
      expect(flight.status()).toBe(200);
      expect(flight.headers()['content-type']).toContain('text/x-component');
      expect(flight.headers()['cache-control']).toMatch(/private.*no-store/);
      const flightBytes = (await flight.body()).byteLength;
      expect(flightBytes).toBeLessThan(maxDocumentBytes);
      console.log(
        JSON.stringify({
          rota: title,
          amostras: samples.length,
          lcpMs: summarize(samples.map((sample) => sample.LCP)),
          inpMs: summarize(samples.map((sample) => sample.INP)),
          cls: summarize(samples.map((sample) => sample.CLS)),
          htmlBytesDecodificados: summarize(samples.map((sample) => sample.htmlBytes)),
          rscBytesDecodificados: flightBytes,
        }),
      );
      await page.getByRole('button', { name: 'Mostrar valores', exact: true }).press('Enter');
      await expect(
        page.getByRole('button', { name: 'Ocultar valores', exact: true }),
      ).toBeFocused();
      await checkLayout(page);
    }

    const switcher = page.getByRole('navigation', {
      name: 'Visualização dos compromissos',
      exact: true,
    });
    await switcher.getByRole('link', { name: 'Calendário', exact: true }).press('Enter');
    const day = page
      .getByRole('table', { name: 'Dias do mês', exact: true })
      .getByRole('link', { name: /15\/03\/2049/ });
    await day.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Vencimentos de 15/03/2049', exact: true }),
    ).toBeVisible();

    await page.goto(collection);
    const visibleMovements = page.getByRole('link', { name: /^Ver movimento: Perf 2049 - / });
    await expect(visibleMovements).toHaveCount(50);
    const firstDetail = page.getByRole('link', {
      name: `Ver movimento: ${first.rows[0].description}`,
      exact: true,
    });
    await expect(firstDetail).toBeVisible();
    await expect(
      page.getByText(next.rows[0].description, exact).filter({ visible: true }),
    ).toHaveCount(0);
    await page.getByRole('link', { name: 'Próxima página', exact: true }).press('Enter');
    await expect(
      page.getByRole('link', { name: `Ver movimento: ${next.rows[0].description}`, exact: true }),
    ).toBeVisible();
    await expect(visibleMovements).toHaveCount(50);
    const filters = page.getByRole('form', { name: 'Filtrar lançamentos', exact: true });
    const disclosure = filters.getByText('Mais filtros', exact);
    await disclosure.focus();
    await expect(disclosure).toBeFocused();
    await page.keyboard.press('Enter');
    const account = filters.locator('select[name="conta"]');
    await expect(account).toBeVisible();
    await account.selectOption(accountId);
    await filters.getByRole('button', { name: 'Aplicar filtros', exact: true }).press('Enter');
    await expect(page).toHaveURL(new RegExp(`conta=${accountId}`));
    await expect(
      page.getByRole('link', {
        name: `Ver movimento: ${filtered.rows[0].description}`,
        exact: true,
      }),
    ).toBeVisible();
    await expect(visibleMovements).toHaveCount(50);
    const results =
      testInfo.project.name === 'mobile'
        ? page.getByRole('list', { name: caption, exact: true })
        : page.getByRole('table', { name: caption, exact: true });
    await expect(results).toBeVisible();

    await page.goto(reconciliation);
    const history = page.getByRole('form', { name: 'Buscar no histórico', exact: true });
    await expect(history, 'A conciliação deve carregar a busca no histórico.').toBeVisible({
      timeout: 5000,
    });
    const historyAccount = history.locator('select[name="conta"]');
    await expect(historyAccount).toBeVisible();
    await historyAccount.selectOption(accountId);
    await history.getByLabel('Descrição do movimento', exact).fill(payment);
    await history.getByRole('button', { name: 'Buscar no histórico', exact: true }).press('Enter');
    await expect(
      page
        .getByRole('region', { name: 'Resultados da busca', exact: true })
        .getByRole('radio', { name: payment, exact: true }),
    ).toBeVisible();
    await checkLayout(page);

    await page.goto(reports);
    const chart = page.getByRole('figure', {
      name: 'Gráfico de gastos por categoria',
      exact: true,
    });
    await expect(chart).toBeVisible();
    await page
      .getByRole('link', { name: `Ver lançamentos de ${category}`, exact: true })
      .press('Enter');
    await expect(
      page.getByRole('region', { name: `Lançamentos de ${category}`, exact: true }),
    ).toBeVisible();
    await checkLayout(page);
    expect(blockedRequests).toBe(0);
  } finally {
    await clearFixtureMfa(member);
  }
});
