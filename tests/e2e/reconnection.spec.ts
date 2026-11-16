import { test, expect, type Page } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';

const originalItem = '11111111-1111-4111-8111-111111111111';
const renewedItem = '77777777-7777-4777-8777-777777777777';
const originalAccount = '33333333-3333-4333-8333-333333333333';
const renewedAccount = '99999999-9999-4999-8999-999999999999';

async function importAccount(page: Page, connectionId: string, aliasId: string) {
  await page.goto(`/app/configuracoes/conexoes/${connectionId}`);
  await page
    .locator('summary')
    .filter({ hasText: /^Sincronização e gestão da conexão$/ })
    .click();
  const form = page
    .getByRole('form', { name: 'Importar dados disponíveis' })
    .filter({ visible: true });
  await expect(form).toBeVisible();
  await form.getByLabel('Conta para importar').selectOption(aliasId);
  await form.getByLabel('Início do intervalo').fill('09/11/2025');
  await form.getByLabel('Fim do intervalo').fill('10/11/2026');
  await form.getByLabel('Motivo da importação').fill('Conferir continuidade da conta sintética');
  await form.getByRole('button', { name: 'Importar lote', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Última página' })).toBeVisible();
}

test('US-04-03: reconexão conserva conta e registro original; compras iguais permanecem para revisão', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = await privateSession(context, 'A');
  try {
    const member = (await client.from('my_membership').select('member_id').single()).data!;
    const accountName = 'Banco para reconexão sintética A';
    let accountId = (
      await client.from('accounts_read').select('id').eq('name', accountName).maybeSingle()
    ).data?.id;
    if (!accountId) {
      const saved = await client.rpc('create_manual_account', {
        p_payload: {
          name: accountName,
          type: 'BANK',
          ownership: 'INDIVIDUAL',
          ownerId: member.member_id,
        },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Preparar conta sintética de reconexão',
      });
      expect(saved.data).toMatchObject({ ok: true });
      accountId = (saved.data as { data: { id: string } }).data.id;
    }
    async function ensureConnection(itemId: string) {
      let connection = (
        await client
          .from('bank_connections_read')
          .select('id,status')
          .eq('item_id', itemId)
          .maybeSingle()
      ).data;
      if (!connection) {
        await page.goto('/app/configuracoes/conexoes');
        await page
          .locator('summary')
          .filter({ hasText: /^Nova conexão$/ })
          .click();
        await expect(page.getByRole('form', { name: 'Configurar conexão' })).toBeVisible();
        if (itemId === renewedItem)
          await page
            .getByRole('button', { name: 'Usar demonstração de reconexão', exact: true })
            .click();
        else await page.getByLabel('Identificador da conexão').fill(itemId);
        await page
          .getByLabel('Motivo da configuração')
          .fill('Configurar demonstração de reconexão');
        await page.getByRole('button', { name: 'Vincular conexão sintética', exact: true }).click();
        await expect(
          page.getByRole('status').filter({ hasText: 'Conexão vinculada.' }),
        ).toBeVisible();
        connection = (
          await client
            .from('bank_connections_read')
            .select('id,status')
            .eq('item_id', itemId)
            .single()
        ).data!;
      }
      return connection;
    }
    const original = await ensureConnection(originalItem);
    let previous = (
      await client
        .from('external_account_refs_read')
        .select('id,valid_until')
        .eq('connection_id', original.id!)
        .eq('external_account_id', originalAccount)
        .eq('account_id', accountId)
        .order('created_at')
        .limit(1)
        .maybeSingle()
    ).data;
    if (!previous) {
      await page.goto('/app/configuracoes/conexoes');
      await page
        .locator('summary')
        .filter({ hasText: /^Gerenciar conexões e correspondências$/ })
        .click();
      const card = page.getByTestId(`connection-${original.id}`);
      await expect(card).toBeVisible();
      await card.getByRole('button', { name: 'Consultar contas disponíveis', exact: true }).click();
      const form = card.getByRole('form', { name: 'Correspondência de conta' });
      await form.getByLabel('Conta da conexão').selectOption(originalAccount);
      await form.getByLabel('Conta do aplicativo').selectOption(accountId);
      await form.getByLabel('Motivo da correspondência').fill('Conta inicial da demonstração');
      await form.getByRole('button', { name: 'Revisar correspondência', exact: true }).click();
      await page
        .getByRole('dialog')
        .getByRole('button', { name: 'Confirmar', exact: true })
        .click();
      await expect(page.getByRole('dialog')).not.toBeVisible();
      previous = (
        await client
          .from('external_account_refs_read')
          .select('id,valid_until')
          .eq('connection_id', original.id!)
          .eq('external_account_id', originalAccount)
          .single()
      ).data!;
    }
    if (!previous.valid_until) await importAccount(page, original.id!, previous.id!);
    const before = (
      await client
        .from('imported_transactions_read')
        .select('transaction_id')
        .eq('connection_id', original.id!)
        .eq('external_id', 'mock-A-BANK-1')
        .single()
    ).data!;
    expect(before.transaction_id).toBeTruthy();
    const renewed = await ensureConnection(renewedItem);
    if (!previous.valid_until) {
      await page.goto('/app/configuracoes/conexoes');
      await page
        .locator('summary')
        .filter({ hasText: /^Gerenciar conexões e correspondências$/ })
        .click();
      const card = page.getByTestId(`connection-${renewed.id}`);
      await expect(card).toBeVisible();
      await card
        .getByRole('button', { name: 'Consultar contas para reconexão', exact: true })
        .click();
      const form = card.getByRole('form', { name: 'Reconexão de conta' });
      await form.getByLabel('Correspondência anterior').selectOption(previous.id!);
      await form.getByLabel('Nova conta da conexão').selectOption(renewedAccount);
      await form.getByLabel('Motivo da reconexão').fill('Nova referência para a mesma conta');
      const review = form.getByRole('button', { name: 'Revisar reconexão', exact: true });
      await review.click();
      const dialog = page.getByRole('dialog');
      await expect(
        dialog.getByRole('heading', { name: 'Confirmar reconexão de conta' }),
      ).toBeFocused();
      await expect(dialog).toContainText(accountName);
      await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await expect(review).toBeFocused();
      await expect(form.getByLabel('Correspondência anterior')).toHaveValue(previous.id!);
      expect(
        (
          await client
            .from('external_account_refs_read')
            .select('valid_until')
            .eq('id', previous.id!)
            .single()
        ).data!.valid_until,
      ).toBeNull();
      await review.click();
      await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
      await expect(dialog).not.toBeVisible();
    }
    const alias = (
      await client
        .from('external_account_refs_read')
        .select('id,account_id')
        .eq('connection_id', renewed.id!)
        .eq('external_account_id', renewedAccount)
        .is('valid_until', null)
        .single()
    ).data!;
    expect(alias.account_id).toBe(accountId);
    expect(
      (
        await client
          .from('external_account_refs_read')
          .select('valid_until')
          .eq('id', previous.id!)
          .single()
      ).data!.valid_until,
    ).toBeTruthy();
    expect(
      (await client.from('bank_connections_read').select('status').eq('id', original.id!).single())
        .data!.status,
    ).toBe('ARCHIVED');
    await importAccount(page, renewed.id!, alias.id!);
    const after = (
      await client
        .from('imported_transactions_read')
        .select('transaction_id')
        .eq('connection_id', renewed.id!)
        .eq('external_id', 'mock-A-BANK-renewed-1')
        .single()
    ).data!;
    expect(after.transaction_id).toBe(before.transaction_id);
    const count = await client
      .from('transactions_read')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
      .eq('source', 'PLUGGY');
    expect(count.error).toBeNull();
    expect(count.count).toBe(2);
    await expect(page.getByTestId('imported-transactions').locator('li')).toHaveCount(2);
    await expect(
      page.getByRole('heading', { name: 'Possíveis coincidências', exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId('duplicate-candidates')).toContainText('Compra sintética A');
    await importAccount(page, renewed.id!, alias.id!);
    expect(
      (
        await client
          .from('transactions_read')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', accountId)
          .eq('source', 'PLUGGY')
      ).count,
    ).toBe(2);
    const event = (
      await client
        .from('audit_events')
        .select('id')
        .eq('entity_id', alias.id!)
        .eq('action', 'connection.reconnect')
        .single()
    ).data!;
    await page.goto(`/app/configuracoes/historico/${event.id}`);
    await expect(page.getByTestId('connection-reconnect-audit')).toContainText(accountName);
    await expect(page.getByTestId('connection-reconnect-audit')).toContainText(originalAccount);
    await expect(page.getByTestId('connection-reconnect-audit')).toContainText(renewedAccount);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa('A');
  }
});
