import { createClient } from '@supabase/supabase-js';
import { test, expect, type Page } from '@playwright/test';
import type { Database } from '../../src/server/db/database.types';
import { privateSession, clearFixtureMfa } from './local-auth';

const expiredItem = '33333333-3333-4333-8333-333333333331';
const originalItem = '11111111-1111-4111-8111-111111111111';
const renewedItem = '77777777-7777-4777-8777-777777777777';
type Client = Awaited<ReturnType<typeof privateSession>>;
async function ensureConnection(page: Page, client: Client, itemId: string) {
  let result = await client
    .from('bank_connections_read')
    .select('id,status,slot,mode,item_id,connector_id,version')
    .eq('item_id', itemId)
    .maybeSingle();
  expect(result.error).toBeNull();
  if (!result.data) {
    await page.goto('/app/configuracoes/conexoes');
    await page
      .locator('summary')
      .filter({ hasText: /^Nova conexão$/ })
      .click();
    const form = page.getByRole('form', { name: 'Configurar conexão' }).filter({ visible: true });
    await expect(form).toBeVisible();
    await form.getByLabel('Identificador da conexão').fill(itemId);
    await form.getByLabel('Motivo da configuração').fill('Conferir autorização sintética A');
    await form.getByRole('button', { name: 'Vincular conexão sintética', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Conexão vinculada.' })).toBeVisible();
    result = await client
      .from('bank_connections_read')
      .select('id,status,slot,mode,item_id,connector_id,version')
      .eq('item_id', itemId)
      .single();
  }
  expect(result.error).toBeNull();
  expect(result.data?.id).toBeTruthy();
  return result.data!;
}
async function financialSnapshot(client: Client) {
  const result = await client
    .from('transactions_read')
    .select('id,cents,status,confirmed_at,payer_id')
    .order('id');
  expect(result.error).toBeNull();
  return result.data;
}

test('US-04-05 / CT-20,52: vencimento não apaga histórico; pausa, conferência e retomada são explícitas', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = await privateSession(context, 'A');
  try {
    const before = await financialSnapshot(client);
    const expired = await ensureConnection(page, client, expiredItem);
    await page.goto(`/app/configuracoes/conexoes/${expired.id}`);
    await expect(
      page.getByText(
        'Autorização vencida. A leitura fica suspensa; renove no Dashboard oficial e verifique a autorização.',
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Buscar dados disponíveis', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Importar dados disponíveis' })).toHaveCount(0);
    await page
      .locator('summary')
      .filter({ hasText: /^Sincronização e gestão da conexão$/ })
      .click();
    const expiredForm = page
      .getByRole('form', { name: 'Administrar conexão' })
      .filter({ visible: true });
    await expect(expiredForm).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Buscar dados disponíveis', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole('form', { name: 'Importar dados disponíveis' })).toHaveCount(0);
    await expiredForm
      .getByLabel('Motivo da alteração')
      .fill('Conferir autorização sintética vencida');
    await expiredForm.getByRole('button', { name: 'Verificar autorização', exact: true }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Ainda há um impedimento' }),
    ).toBeVisible();
    expect(await financialSnapshot(client)).toEqual(before);

    const existing = await client
      .from('bank_connections_read')
      .select('item_id,status')
      .in('item_id', [originalItem, renewedItem]);
    expect(existing.error).toBeNull();
    const item =
      existing.data?.find((row) => row.item_id === renewedItem && row.status !== 'ARCHIVED')
        ?.item_id ?? originalItem;
    const connection = await ensureConnection(page, client, item);
    expect(connection.status).not.toBe('ARCHIVED');
    const claims = await client.auth.getClaims();
    expect(claims.error).toBeNull();
    expect(claims.data?.claims.aal).toBe('aal2');
    const service = createClient<Database>(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SECRET_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    // Fixture local: representa o consentimento antigo antes da renovação no mesmo item.
    const stale = await service.rpc('refresh_bank_connection', {
      p_actor_user_id: claims.data!.claims.sub,
      p_session_aal: 'aal2',
      p_payload: {
        connectionId: connection.id,
        slot: connection.slot,
        mode: connection.mode,
        itemId: connection.item_id,
        connectorId: connection.connector_id,
        isSandbox: true,
        status: 'UPDATED',
        consentExpiresAt: '2020-01-01T00:00:00Z',
        executionStatus: 'SUCCESS',
        accountsUpdated: false,
      },
      p_version: connection.version!,
      p_key: crypto.randomUUID(),
      p_reason: 'Representar consentimento antigo da fixture local',
      p_resume: false,
    });
    expect(stale.error).toBeNull();
    expect(stale.data).toMatchObject({ ok: true, data: { blockedCode: 'CONSENT_EXPIRED' } });
    await page.goto(`/app/configuracoes/conexoes/${connection.id}`);
    await page
      .locator('summary')
      .filter({ hasText: /^Sincronização e gestão da conexão$/ })
      .click();
    const form = page.getByRole('form', { name: 'Administrar conexão' }).filter({ visible: true });
    await expect(form).toBeVisible();
    await form.getByLabel('Motivo da alteração').fill('Conferir renovação do mesmo item sintético');
    await form.getByRole('button', { name: 'Verificar autorização', exact: true }).click();
    await expect(
      form.getByRole('status').filter({ hasText: 'Autorização verificada.' }),
    ).toBeVisible();
    if (connection.status === 'ACTIVE') {
      const pause = form.getByRole('button', { name: 'Pausar no aplicativo', exact: true });
      await expect(pause).toBeEnabled();
      await pause.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('dialog');
      await expect(
        dialog.getByRole('heading', { name: 'Confirmar pausa no aplicativo' }),
      ).toBeFocused();
      await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await expect(pause).toBeFocused();
      await pause.click();
      await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
      await expect(dialog).not.toBeVisible();
    }
    await expect(
      form.getByRole('button', { name: 'Retomar no aplicativo', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Buscar dados disponíveis', exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Retomar sincronização', exact: true }),
    ).toHaveCount(0);
    expect(await financialSnapshot(client)).toEqual(before);
    await form.getByLabel('Motivo da alteração').fill('Retomar buscas da conexão sintética');
    await form.getByRole('button', { name: 'Retomar no aplicativo', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByRole('dialog')).not.toBeVisible();
    await expect(
      form.getByRole('button', { name: 'Pausar no aplicativo', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Buscar dados disponíveis', exact: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 360, height: 800 });
    const mobilePause = form.getByRole('button', { name: 'Pausar no aplicativo', exact: true });
    await expect(mobilePause).toBeEnabled();
    await form.getByLabel('Motivo da alteração').focus();
    await mobilePause.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      window.scrollTo({
        top: window.scrollY + rect.top - (window.innerHeight - rect.height - 8),
        behavior: 'instant',
      });
    });
    await page.keyboard.press('Tab');
    await expect(
      form.getByRole('button', { name: 'Verificar autorização', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(mobilePause).toBeFocused();
    const focusedAction = await mobilePause.evaluate((button) => {
      const bar = document.querySelector('.mobile-bar');
      if (!bar) throw new Error('Navegação mobile não encontrada.');
      const rect = button.getBoundingClientRect();
      const center = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return {
        bottom: rect.bottom,
        barTop: bar.getBoundingClientRect().top,
        receivesCenter: center === button || button.contains(center),
      };
    });
    expect(focusedAction.bottom).toBeLessThanOrEqual(focusedAction.barTop);
    expect(focusedAction.receivesCenter).toBe(true);
    const after = await client
      .from('bank_connections_read')
      .select('id,item_id,consent_expires_at')
      .eq('id', connection.id!)
      .single();
    expect(after.error).toBeNull();
    expect(after.data).toMatchObject({
      id: connection.id,
      item_id: connection.item_id,
      consent_expires_at: null,
    });
    expect(await financialSnapshot(client)).toEqual(before);
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    const event = await client
      .from('audit_events')
      .select('id')
      .eq('entity_id', connection.id!)
      .eq('action', 'connection.resume')
      .order('created_at', { ascending: false })
      .limit(1)
      .single();
    expect(event.error).toBeNull();
    await page.goto(`/app/configuracoes/historico/${event.data!.id}`);
    await expect(page.getByTestId('connection-state-audit')).toContainText(
      'O histórico foi preservado.',
    );
    await page.setViewportSize({ width: 360, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa('A');
  }
});
