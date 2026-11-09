import { test, expect } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';

test('US-04-01: titular configura conexão sintética e confirma a correspondência sem credenciais no navegador', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const itemId = '22222222-2222-4222-8222-222222222222';
  try {
    const member = (await client.from('my_membership').select('member_id').single()).data!;
    const name = 'Banco para conexão sintética B';
    let accountId = (await client.from('accounts_read').select('id').eq('name', name).maybeSingle())
      .data?.id;
    if (!accountId) {
      const saved = await client.rpc('create_manual_account', {
        p_payload: { name, type: 'BANK', ownership: 'INDIVIDUAL', ownerId: member.member_id },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Conta interna para correspondência sintética',
      });
      expect(saved.data).toMatchObject({ ok: true });
      accountId = (saved.data as { data: { id: string } }).data.id;
    }
    const existing = (
      await client.from('bank_connections_read').select('id').eq('item_id', itemId).maybeSingle()
    ).data;
    const before = await client
      .from('transactions_read')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId);
    expect(before.error).toBeNull();
    expect(typeof before.count).toBe('number');
    await page.goto('/app/configuracoes/conexoes');
    await expect(
      page.getByRole('heading', { name: 'Conexões bancárias', exact: true }),
    ).toBeVisible();
    await expect(page.getByLabel(/Client Secret|senha bancária/i)).toHaveCount(0);
    await page.getByLabel('Identificador da conexão').fill('99999999-9999-4999-8999-999999999999');
    await page.getByLabel('Motivo da configuração').fill('Conectar demonstração do integrante B');
    await page.getByRole('button', { name: 'Vincular conexão sintética', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Não foi possível' })).toBeVisible();
    await expect(page.getByLabel('Motivo da configuração')).toHaveValue(
      'Conectar demonstração do integrante B',
    );
    await page.getByLabel('Identificador da conexão').fill(itemId);
    await page.getByRole('button', { name: 'Vincular conexão sintética', exact: true }).click();
    if (existing)
      await expect(page.getByRole('alert').filter({ hasText: 'já está cadastrada' })).toBeVisible();
    else
      await expect(
        page.getByRole('status').filter({ hasText: 'Conexão vinculada.' }),
      ).toBeVisible();
    const connection = (
      await client
        .from('bank_connections_read')
        .select('id,mode,owner_id')
        .eq('item_id', itemId)
        .single()
    ).data!;
    expect(connection.mode).toBe('mock');
    expect(connection.owner_id).toBe(member.member_id);
    const card = page.getByTestId(`connection-${connection.id}`);
    await expect(card).toBeVisible();
    await card.getByRole('button', { name: 'Consultar contas disponíveis', exact: true }).click();
    await card.getByLabel('Conta da conexão').selectOption('55555555-5555-4555-8555-555555555555');
    await card.getByLabel('Conta do aplicativo').selectOption(accountId);
    await card
      .getByLabel('Motivo da correspondência')
      .fill('Mesma conta na demonstração sintética');
    await card.getByRole('button', { name: 'Revisar correspondência', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(name);
    await expect(dialog).toContainText('Conta sintética B');
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(card.getByLabel('Conta do aplicativo')).toHaveValue(accountId);
    const alias = (
      await client
        .from('external_account_refs_read')
        .select('id')
        .eq('connection_id', connection.id)
        .eq('external_account_id', '55555555-5555-4555-8555-555555555555')
        .is('valid_until', null)
        .maybeSingle()
    ).data;
    await card.getByRole('button', { name: 'Revisar correspondência', exact: true }).click();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    if (alias) {
      await expect(dialog).toContainText('já tem correspondência');
      await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    } else await expect(dialog).not.toBeVisible();
    const refs = await client
      .from('external_account_refs_read')
      .select('id,account_id', { count: 'exact' })
      .eq('connection_id', connection.id)
      .eq('external_account_id', '55555555-5555-4555-8555-555555555555')
      .is('valid_until', null);
    expect(refs.count).toBe(1);
    expect(refs.data?.[0].account_id).toBe(accountId);
    const after = await client
      .from('transactions_read')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId);
    expect(after.error).toBeNull();
    expect(after.count).toBe(before.count);
    const connectionEvent = (
      await client
        .from('audit_events')
        .select('id')
        .eq('entity_id', connection.id)
        .eq('action', 'connection.register')
        .single()
    ).data!;
    await page.goto('/app/configuracoes?tipo=connection.register');
    await expect(page.getByLabel('Tipo de alteração')).toHaveValue('connection.register');
    await page
      .locator(`a[href^="/app/configuracoes/historico/${connectionEvent.id}"]`)
      .filter({ visible: true })
      .click();
    await expect(page.getByTestId('connection-audit')).toContainText('Espaço B');
    await expect(page.getByTestId('connection-audit')).toContainText(itemId);
    const aliasEvent = (
      await client
        .from('audit_events')
        .select('id')
        .eq('entity_id', refs.data![0].id!)
        .eq('action', 'connection.alias')
        .single()
    ).data!;
    await page.goto('/app/configuracoes?tipo=connection.alias');
    await expect(page.getByLabel('Tipo de alteração')).toHaveValue('connection.alias');
    await page
      .locator(`a[href^="/app/configuracoes/historico/${aliasEvent.id}"]`)
      .filter({ visible: true })
      .click();
    await expect(page.getByTestId('connection-alias-audit')).toContainText(name);
    await expect(page.getByTestId('connection-alias-audit')).toContainText(
      '55555555-5555-4555-8555-555555555555',
    );
  } finally {
    await clearFixtureMfa();
  }
});
