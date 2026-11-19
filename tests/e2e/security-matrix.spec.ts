import { expect, test, type APIResponse, type Page, type Response } from '@playwright/test';
import { z } from 'zod';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

const origin = 'http://127.0.0.1:3000';
const period = '2059-09';
const transactionsApi = `/api/transactions?periodo=${period}`;
const exact = { exact: true };

function expectPrivate(response: APIResponse | Response) {
  const policy = response
    .headers()
    ['cache-control']?.split(',')
    .map((value) => value.trim());
  expect(policy).toEqual(expect.arrayContaining(['private', 'no-store']));
  expect(policy).not.toContain('public');
}

async function importDescription(page: Page, accountId: string, description: string) {
  const target = `${origin}/app/importacoes/nova?periodo=${period}`;
  await page.goto(target);
  await expect(page).toHaveURL(target);
  await expect(
    page.getByRole('heading', { name: 'Importar extrato sintético', exact: true }),
  ).toBeVisible();
  const form = page.getByRole('form', { name: 'Preparar importação de extrato' });
  const account = form.getByLabel('Conta do extrato');
  await expect(account).toBeVisible();
  await account.selectOption(accountId, { timeout: 5000 });
  await form.getByLabel('Formato do arquivo').selectOption('CSV');
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: 'privacidade-sintetica.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Data;Descrição;Valor\n08/09/2059;${description};-17,34\n`),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page.getByLabel('Motivo da importação').fill('Importação sintética de privacidade');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}

test('US-11-03: download só recebe POST da origem exata e da sessão privada', async ({
  context,
  request,
}) => {
  const path = `/api/attachments/${crypto.randomUUID()}/download`;
  try {
    await privateSession(context, 'A');
    const unexpectedOrigins: Record<string, string>[] = [{}, { Origin: 'http://127.0.0.1:3001' }];
    for (const headers of unexpectedOrigins) {
      const response = await context.request.post(path, { headers });
      expect(response.status()).toBe(403);
      expectPrivate(response);
    }

    const anonymous = await request.post(path, { headers: { Origin: origin } });
    expect(anonymous.status()).toBe(401);
    expectPrivate(anonymous);

    const get = await context.request.get(path);
    expect(get.status()).toBe(405);
    expectPrivate(get);
    const head = await context.request.head(path);
    expect(head.status()).toBe(405);
    expectPrivate(head);
  } finally {
    await clearFixtureMfa('A');
  }
});

test('US-11-03: sessão inválida, expirada ou ausente não lê a API financeira', async ({
  context,
  request,
}) => {
  try {
    await privateSession(context, 'A');
    const authCookies = (await context.cookies(origin))
      .filter(({ name }) => /^sb-.+-auth-token(?:\.\d+)?$/.test(name))
      .map(({ name, domain, path }) => ({ name, domain, path }));
    expect(authCookies.length > 0).toBe(true);
    const name = authCookies[0].name.replace(/\.\d+$/, '');

    expect((await context.request.get(transactionsApi)).status()).toBe(200);
    const expired = Math.floor(Date.now() / 1000) - 60;
    await context.addCookies(
      authCookies.map((cookie) => ({
        ...cookie,
        value: 'expired-synthetic-session',
        expires: expired,
      })),
    );
    expect((await context.cookies(origin)).some(({ name }) => /-auth-token/.test(name))).toBe(
      false,
    );
    const afterExpiry = await context.request.get(transactionsApi);
    expect(afterExpiry.status()).toBe(401);
    expectPrivate(afterExpiry);

    await context.addCookies([{ name, value: 'invalid-synthetic-session', url: origin }]);
    const invalid = await context.request.get(transactionsApi);
    expect(invalid.status()).toBe(401);
    expectPrivate(invalid);

    const absent = await request.head(transactionsApi);
    expect(absent.status()).toBe(401);
    expectPrivate(absent);
    expect((await absent.body()).byteLength).toBe(0);
  } finally {
    await clearFixtureMfa('A');
  }
});

test('US-11-03: texto importado permanece literal e a sessão seguinte não recebe o extrato anterior', async ({
  context,
  page,
}) => {
  test.setTimeout(60_000);
  const marker = `Extrato sintético ${crypto.randomUUID().slice(0, 8)}`;
  const description = `${marker} <em>texto de origem</em>`;
  try {
    const owner = await privateSession(context, 'A');
    const ownerMembership = await owner.from('my_membership').select('household_id').single();
    expect(ownerMembership.error).toBeNull();
    const account = parseResult(
      (
        await owner.rpc('create_manual_account', {
          p_payload: { name: marker, type: 'BANK', ownership: 'JOINT', ownerId: null },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Conta sintética para prova de isolamento de sessão',
        })
      ).data,
      z.object({ id: z.uuid() }),
    );
    if (!account.ok) throw new Error('Conta sintética indisponível.');
    await importDescription(page, account.data.id, description);

    const filter = `&conta=${account.data.id}`;
    const list = `/app/lancamentos?periodo=${period}${filter}`;
    const api = transactionsApi + filter;
    const html = await page.goto(list);
    if (!html) throw new Error('HTML financeiro ausente.');
    expect(html.status()).toBe(200);
    expectPrivate(html);
    expect(html.headers()['content-type']).toContain('text/html');
    expect(html.headers()['x-content-type-options']).toBe('nosniff');
    expect(html.headers()['content-security-policy']).toContain("frame-ancestors 'none'");
    expect((await html.text()).includes('&lt;em&gt;texto de origem&lt;/em&gt;')).toBe(true);

    const head = await page.request.head(list);
    expect(head.status()).toBe(200);
    expectPrivate(head);
    expect((await head.body()).byteLength).toBe(0);

    const json = await page.request.get(api);
    expect(json.status()).toBe(200);
    expectPrivate(json);
    expect(await json.json()).toMatchObject({
      ok: true,
      rows: [{ description, source: 'CSV' }],
    });

    const movement = page.getByRole('link', { name: `Ver movimento: ${description}`, exact: true });
    const href = await movement.getAttribute('href');
    if (!href?.startsWith('/app/lancamentos/')) throw new Error('Detalhe do movimento ausente.');
    const flight = new URL(href, origin);
    flight.searchParams.set('_rsc', '');
    const rsc = await page.request.get(flight.href, { headers: { RSC: '1' } });
    expect(rsc.status()).toBe(200);
    expectPrivate(rsc);
    expect(rsc.headers()['content-type']).toContain('text/x-component');
    expect((await rsc.text()).includes(marker)).toBe(true);
    await movement.click();
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    await expect(page.locator('main em').filter({ hasText: 'texto de origem' })).toHaveCount(0);

    await context.setOffline(true);
    await expect(page.getByRole('heading', { name: 'Sem conexão', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeHidden();
    await context.setOffline(false);

    await page.getByRole('button', { name: 'Sair', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goBack();
    await expect(page.getByRole('heading', { name: description, exact: true })).toHaveCount(0);
    await expect(page).toHaveURL(/\/login(?:\?|$)/);

    const other = await privateSession(context, 'external');
    const otherMembership = await other.from('my_membership').select('household_id').single();
    expect(otherMembership.error).toBeNull();
    expect(otherMembership.data?.household_id).toBeTruthy();
    expect(otherMembership.data?.household_id).not.toBe(ownerMembership.data?.household_id);

    const repeated = await page.goto(list);
    if (!repeated) throw new Error('HTML da segunda sessão ausente.');
    expect(repeated.status()).toBe(200);
    expectPrivate(repeated);
    expect((await repeated.text()).includes(marker)).toBe(false);
    await expect(page.getByRole('heading', { name: 'Lançamentos', exact: true })).toBeVisible();
    await expect(page.getByText(description, exact)).toHaveCount(0);

    const secondApi = await page.request.get(api);
    expect(secondApi.status()).toBe(200);
    expectPrivate(secondApi);
    expect(await secondApi.json()).toMatchObject({ ok: true, rows: [], count: 0 });

    const secondFlight = await page.request.get(flight.href, { headers: { RSC: '1' } });
    expectPrivate(secondFlight);
    expect(secondFlight.headers()['content-type']).toContain('text/x-component');
    expect((await secondFlight.text()).includes(marker)).toBe(false);
  } finally {
    await clearFixtureMfa('A');
    await clearFixtureMfa('external');
  }
});
