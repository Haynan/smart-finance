import { test, expect, type Page } from '@playwright/test';
import { privateSession, localSession, clearFixtureMfa } from './local-auth';

const origin = 'http://127.0.0.1:3000';
const originalItem = '11111111-1111-4111-8111-111111111111';
const renewedItem = '77777777-7777-4777-8777-777777777777';
type Client = Awaited<ReturnType<typeof privateSession>>;

function secret(name: 'PLUGGY_A_WEBHOOK_SECRET' | 'PLUGGY_B_WEBHOOK_SECRET' | 'CRON_SECRET') {
  const value = process.env[name];
  if (!value) throw new Error('Segredo temporário da jornada indisponível.');
  return value;
}

async function ingress(path: string, init: RequestInit) {
  try {
    return await fetch(`${origin}${path}`, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
  } catch {
    // O erro de transporte do runner não pode incluir cabeçalhos com os segredos temporários.
    throw new Error('Não foi possível consultar o ingresso local de sincronização.');
  }
}

function webhook(payload: unknown, key = secret('PLUGGY_A_WEBHOOK_SECRET')) {
  return ingress('/api/webhooks/pluggy/A', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Pluggy-Secret': key },
    body: JSON.stringify(payload),
  });
}

async function currentJob(client: Client, connectionId: string) {
  const response = await client
    .from('sync_jobs_read')
    .select('id,state,version,last_completed_at')
    .eq('connection_id', connectionId)
    .maybeSingle();
  expect(response.error).toBeNull();
  return response.data;
}

async function completeJob(client: Client, connectionId: string, afterVersion = 0) {
  await expect
    .poll(async () => {
      const job = await currentJob(client, connectionId);
      return job?.state === 'COMPLETE' && job.version! > afterVersion;
    })
    .toBe(true);
  const job = await currentJob(client, connectionId);
  expect(job).not.toBeNull();
  return job!;
}

async function canonicalIds(client: Client, accountId: string) {
  const result = await client
    .from('transactions_read')
    .select('id,confirmed_at,payer_id')
    .eq('account_id', accountId)
    .eq('source', 'PLUGGY')
    .order('id');
  expect(result.error).toBeNull();
  return result.data!;
}

async function prepareTarget(page: Page, client: Client) {
  const configured = await client
    .from('bank_connections_read')
    .select('id,item_id,status,version')
    .eq('slot', 'A')
    .eq('mode', 'mock')
    .in('item_id', [originalItem, renewedItem]);
  expect(configured.error).toBeNull();
  let connection =
    configured.data?.find((row) => row.item_id === renewedItem && row.status === 'ACTIVE') ??
    configured.data?.find((row) => row.item_id === originalItem && row.status === 'ACTIVE');
  if (!connection) {
    const itemId = configured.data?.some((row) => row.item_id === originalItem)
      ? renewedItem
      : originalItem;
    expect(configured.data?.some((row) => row.item_id === itemId)).toBe(false);
    await page.goto('/app/configuracoes/conexoes');
    await page
      .locator('summary')
      .filter({ hasText: /^Nova conexão$/ })
      .click();
    await expect(page.getByRole('form', { name: 'Configurar conexão' })).toBeVisible();
    await page.getByLabel('Identificador da conexão').fill(itemId);
    await page.getByLabel('Motivo da configuração').fill('Preparar sincronização sintética A');
    await page.getByRole('button', { name: 'Vincular conexão sintética', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Conexão vinculada.' })).toBeVisible();
    const created = await client
      .from('bank_connections_read')
      .select('id,item_id,status,version')
      .eq('item_id', itemId)
      .single();
    expect(created.error).toBeNull();
    connection = created.data!;
  }
  const externalAccountId =
    connection.item_id === originalItem
      ? '33333333-3333-4333-8333-333333333333'
      : '99999999-9999-4999-8999-999999999999';
  const existing = await client
    .from('external_account_refs_read')
    .select('id,account_id')
    .eq('connection_id', connection.id!)
    .eq('external_account_id', externalAccountId)
    .is('valid_until', null)
    .maybeSingle();
  expect(existing.error).toBeNull();
  let alias = existing.data;
  if (!alias) {
    const name = 'Banco para reconexão sintética A';
    const account = await client.from('accounts_read').select('id').eq('name', name).maybeSingle();
    expect(account.error).toBeNull();
    let accountId = account.data?.id;
    if (!accountId) {
      const member = await client.from('my_membership').select('member_id').single();
      expect(member.error).toBeNull();
      await page.goto('/app/contas');
      await page
        .locator('summary')
        .filter({ hasText: /^Nova conta$/ })
        .click();
      const form = page.getByRole('form', { name: 'Nova conta manual' }).filter({ visible: true });
      await expect(form).toBeVisible();
      await form.getByLabel('Nome da conta').fill(name);
      await form.getByLabel('Tipo da conta').selectOption('BANK');
      await form.getByLabel('Titularidade').selectOption('INDIVIDUAL');
      await form.getByLabel('Titular da conta').selectOption(member.data!.member_id!);
      await form.getByLabel('Motivo do cadastro').fill('Conta para sincronização sintética');
      await form.getByRole('button', { name: 'Criar conta', exact: true }).click();
      await expect(
        page
          .getByRole('table', { name: 'Contas cadastradas' })
          .getByRole('row')
          .filter({ hasText: name }),
      ).toBeVisible();
      const saved = await client.from('accounts_read').select('id').eq('name', name).single();
      expect(saved.error).toBeNull();
      accountId = saved.data!.id;
    }
    await page.goto('/app/configuracoes/conexoes');
    await page
      .locator('summary')
      .filter({ hasText: /^Gerenciar conexões e correspondências$/ })
      .click();
    const card = page.getByTestId(`connection-${connection.id}`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Consultar contas disponíveis', exact: true }).click();
    const form = card.getByRole('form', { name: 'Correspondência de conta' });
    await form.getByLabel('Conta da conexão').selectOption(externalAccountId);
    await form.getByLabel('Conta do aplicativo').selectOption(accountId!);
    await form.getByLabel('Motivo da correspondência').fill('Correspondência sintética da busca');
    await form.getByRole('button', { name: 'Revisar correspondência', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    const saved = await client
      .from('external_account_refs_read')
      .select('id,account_id')
      .eq('connection_id', connection.id!)
      .eq('external_account_id', externalAccountId)
      .is('valid_until', null)
      .single();
    expect(saved.error).toBeNull();
    alias = saved.data!;
  }
  return { connection, alias, externalAccountId };
}

test('US-04-04: busca em segundo plano conclui e webhook repetido conserva o histórico', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = await privateSession(context, 'A');
  try {
    const { connection, alias } = await prepareTarget(page, client);
    const before = await currentJob(client, connection.id!);
    await page.goto(`/app/configuracoes/conexoes/${connection.id}`);
    await page
      .locator('summary')
      .filter({ hasText: /^Sincronização e gestão da conexão$/ })
      .click();
    await expect(
      page.getByRole('heading', { name: 'Sincronização em segundo plano', exact: true }),
    ).toBeVisible();
    const pending = page.waitForResponse(
      (response) =>
        response.url().endsWith(`/api/sync/connections/${connection.id}/request`) &&
        response.request().method() === 'POST',
    );
    await page.getByRole('button', { name: 'Buscar dados disponíveis', exact: true }).click();
    const response = await pending;
    if (!before) expect(response.status()).toBe(202);
    else expect([202, 429]).toContain(response.status());
    if (response.status() === 429) {
      expect(response.headers()['retry-after']).toMatch(/^[1-9]\d*$/);
      await expect(
        page.getByRole('alert').filter({ hasText: 'consulta já foi solicitada' }),
      ).toContainText('consulta já foi solicitada');
    } else {
      expect(await response.json()).toMatchObject({ ok: true });
      await expect(page.getByRole('status').filter({ hasText: 'Busca agendada.' })).toBeVisible();
    }
    const initial = await completeJob(client, connection.id!);
    await page.getByRole('button', { name: 'Atualizar situação', exact: true }).click();
    await expect(page.getByTestId(`sync-job-${initial.id}`)).toContainText('Concluída');
    const imported = await canonicalIds(client, alias.account_id!);
    expect(imported).toHaveLength(connection.item_id === renewedItem ? 2 : 1);
    for (const record of imported) {
      expect(record.confirmed_at).toBeNull();
      expect(record.payer_id).toBeNull();
    }
    await expect(page.getByTestId('imported-transactions')).toContainText('Compra sintética A');
    const event = {
      event: 'item/updated',
      eventId: crypto.randomUUID(),
      clientId: 'mock-A',
      itemId: connection.item_id,
    };
    const received = await webhook(event);
    expect(received.status).toBe(202);
    expect(await received.json()).toEqual({ accepted: true });
    const synced = await completeJob(client, connection.id!, initial.version!);
    expect(await canonicalIds(client, alias.account_id!)).toEqual(imported);
    const repeated = await webhook(event);
    expect(repeated.status).toBe(202);
    expect(await repeated.json()).toEqual({ accepted: true });
    const afterDuplicate = await completeJob(client, connection.id!);
    expect(afterDuplicate.version).toBe(synced.version);
    expect(afterDuplicate.last_completed_at).toBe(synced.last_completed_at);
    expect(await canonicalIds(client, alias.account_id!)).toEqual(imported);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa('A');
  }
});

test('US-04-04: origens, sessão, segredos por slot, cron e retomada respeitam o ingresso', async ({
  page,
  context,
  browser,
}) => {
  const client = await privateSession(context, 'A');
  const other = await browser.newContext({ baseURL: origin });
  try {
    const { connection } = await prepareTarget(page, client);
    const requestPath = `/api/sync/connections/${connection.id}/request`;
    const command = { version: connection.version, key: crypto.randomUUID() };
    const rejectedOrigins: Record<string, string>[] = [{}, { Origin: 'https://foreign.invalid' }];
    for (const headers of rejectedOrigins)
      expect((await context.request.post(requestPath, { headers, data: command })).status()).toBe(
        403,
      );
    expect(
      (
        await ingress(requestPath, {
          method: 'POST',
          headers: { Origin: origin, 'Content-Type': 'application/json' },
          body: JSON.stringify(command),
        })
      ).status,
    ).toBe(401);
    await localSession(other, 'b@example.test');
    expect(
      (
        await other.request.post(requestPath, { headers: { Origin: origin }, data: command })
      ).status(),
    ).toBe(403);
    await privateSession(other, 'B');
    expect(
      (
        await other.request.post(requestPath, { headers: { Origin: origin }, data: command })
      ).status(),
    ).toBe(403);
    const event = {
      event: 'item/updated',
      eventId: crypto.randomUUID(),
      clientId: 'mock-A',
      itemId: connection.item_id,
    };
    expect((await webhook(event, secret('PLUGGY_B_WEBHOOK_SECRET'))).status).toBe(401);
    expect((await webhook(event, 'invalid')).status).toBe(401);
    const before = await currentJob(client, connection.id!);
    expect((await webhook({ ...event, clientId: 'mock-B' })).status).toBe(202);
    expect(await currentJob(client, connection.id!)).toEqual(before);
    const scheduled = await context.request.post(requestPath, {
      headers: { Origin: origin },
      data: command,
    });
    if (!before) expect(scheduled.status()).toBe(202);
    else expect([202, 429]).toContain(scheduled.status());
    if (scheduled.status() === 429)
      expect(scheduled.headers()['retry-after']).toMatch(/^[1-9]\d*$/);
    await completeJob(client, connection.id!);
    expect((await ingress('/api/cron/daily?secret=synthetic', { method: 'GET' })).status).toBe(401);
    const headers = { Authorization: `Bearer ${secret('CRON_SECRET')}` };
    expect(
      (await ingress('/api/cron/daily?source=synthetic', { method: 'GET', headers })).status,
    ).toBe(400);
    expect((await ingress('/api/cron/daily', { method: 'POST', headers })).status).toBe(405);
    // A base retida pode ter mais recorrências do que cabem em uma execução.
    await expect
      .poll(async () => {
        const cron = await ingress('/api/cron/daily', { method: 'GET', headers });
        expect([202, 503]).toContain(cron.status);
        expect(await cron.json()).toEqual({ accepted: cron.status === 202 });
        const status = await client.rpc('read_operational_status', { p_page: 1 });
        expect(status.error).toBeNull();
        expect(status.data).toMatchObject({
          ok: true,
          data: {
            cron: {
              state: cron.status === 202 ? 'SUCCEEDED' : 'PARTIAL',
              finishedAt: expect.any(String),
            },
          },
        });
        return cron.status;
      })
      .toBe(202);
    const job = await completeJob(client, connection.id!);
    const resumePath = `/api/sync/jobs/${job.id}/resume`;
    const stale = await context.request.post(resumePath, {
      headers: { Origin: origin },
      data: { version: job.version! + 1000, key: crypto.randomUUID() },
    });
    expect(stale.status()).toBe(409);
    const resume = await context.request.post(resumePath, {
      headers: { Origin: origin },
      data: { version: job.version, key: crypto.randomUUID() },
    });
    expect(resume.status()).toBe(202);
    expect(await resume.json()).toMatchObject({
      ok: true,
      data: { jobId: job.id, state: 'COMPLETE' },
    });
  } finally {
    await other.close();
    await clearFixtureMfa('A');
    await clearFixtureMfa('B');
  }
});
