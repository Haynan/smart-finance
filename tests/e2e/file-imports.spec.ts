import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { test, expect, type Page } from '@playwright/test';
import { parseResult } from '../../src/server/commands/result';
import { privateSession, clearFixtureMfa } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
async function account(client: Client, name: string) {
  const current = await client
    .from('accounts_read')
    .select('id,balance_cents,balance_date')
    .eq('name', name)
    .maybeSingle();
  expect(current.error).toBeNull();
  if (current.data) return current.data;
  const member = await client.from('my_membership').select('member_id').single();
  expect(member.error).toBeNull();
  const saved = await client.rpc('create_manual_account', {
    p_payload: { name, type: 'BANK', ownership: 'INDIVIDUAL', ownerId: member.data!.member_id },
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Preparar conta de extrato exclusivamente sintético',
  });
  expect(saved.error).toBeNull();
  const parsed = parseResult(saved.data, z.object({ id: z.uuid() }));
  if (!parsed.ok) throw new Error('Não foi possível criar a conta sintética.');
  const created = await client
    .from('accounts_read')
    .select('id,balance_cents,balance_date')
    .eq('id', parsed.data.id)
    .single();
  expect(created.error).toBeNull();
  return created.data!;
}
async function prepare(page: Page, accountId: string, buffer: Buffer, format: 'CSV' | 'OFX') {
  await page.goto('/app/importacoes/nova');
  const form = page
    .getByRole('form', { name: 'Preparar importação de extrato' })
    .filter({ visible: true });
  await form.getByLabel('Conta do extrato').selectOption(accountId);
  await form.getByLabel('Formato do arquivo').selectOption(format);
  await form.getByLabel('Arquivo sintético').setInputFiles({
    name: `extrato-sintetico.${format.toLowerCase()}`,
    mimeType: format === 'CSV' ? 'text/csv' : 'application/x-ofx',
    buffer,
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
}
async function confirm(page: Page, reason: string) {
  await page.getByLabel('Motivo da importação').filter({ visible: true }).fill(reason);
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await expect(
    page
      .getByRole('dialog')
      .getByRole('heading', { name: 'Confirmar importação do extrato', exact: true }),
  ).toBeFocused();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}
async function batch(client: Client, accountId: string, file: Buffer) {
  const result = await client
    .from('import_batches_read')
    .select('*')
    .eq('account_id', accountId)
    .eq('file_hash', createHash('sha256').update(file).digest('hex'))
    .single();
  expect(result.error).toBeNull();
  expect(result.data?.id).toBeTruthy();
  return result.data!;
}
async function snapshot(client: Client, accountId: string) {
  const result = await client
    .from('transactions_read')
    .select('id,cents,source,confirmed_at,payer_id')
    .eq('account_id', accountId)
    .is('import_undone_at', null)
    .order('id');
  expect(result.error).toBeNull();
  return result.data;
}

test('US-04-06 / CT-14,15,41: CSV sintético preserva repetidas, processa dois blocos e desfaz sem apagar origem', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = await privateSession(context, 'A');
  try {
    const target = await account(client, 'Conta para extratos sintéticos A');
    const before = await snapshot(client, target.id!);
    const run = crypto.randomUUID();
    const content = Buffer.from(
      `Data;Descrição;Valor\n${Array.from({ length: 201 }, (_, index) => `10/11/2026;${index === 2 ? `https://untrusted.invalid/${'x'.repeat(400)}` : `${index < 2 ? 'Compras legítimas iguais' : `Compra sintética ${index + 1}`} ${run}`};-120,95`).join('\n')}\n`,
    );
    await prepare(
      page,
      target.id!,
      Buffer.from('Data;Descrição;Valor\n31/02/2026;Inválida;-120,95\n'),
      'CSV',
    );
    await expect(page.getByRole('alert').filter({ hasText: /Linha|campo/ })).toBeVisible();
    expect(await snapshot(client, target.id!)).toEqual(before);
    await prepare(page, target.id!, content, 'CSV');
    await expect(
      page.locator('[data-testid^="preview-row-"]').filter({ visible: true }),
    ).toHaveCount(20);
    await expect(
      page.getByText(/todas as linhas legítimas/).filter({ visible: true }),
    ).toBeVisible();
    await page.setViewportSize({ width: 360, height: 800 });
    await page.getByTestId('preview-row-3').filter({ visible: true }).locator('summary').click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Próxima página', exact: true }).click();
    await expect(page.getByTestId('preview-row-21').filter({ visible: true })).toBeVisible();
    await page
      .getByLabel('Motivo da importação')
      .filter({ visible: true })
      .fill('Importar 201 registros sintéticos');
    await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect(await snapshot(client, target.id!)).toEqual(before);
    await confirm(page, 'Importar 201 registros sintéticos');
    const saved = await batch(client, target.id!, content);
    expect(saved.state).toBe('COMPLETE');
    expect(saved.inserted).toBe(201);
    const records = await client
      .from('import_rows_read')
      .select('ordinal,transaction_id', { count: 'exact' })
      .eq('batch_id', saved.id!)
      .order('ordinal');
    expect(records.error).toBeNull();
    expect(records.count).toBe(201);
    expect(new Set(records.data!.map((row) => row.transaction_id)).size).toBe(201);
    const unchangedBalance = await client
      .from('accounts_read')
      .select('balance_cents,balance_date')
      .eq('id', target.id!)
      .single();
    expect(unchangedBalance.data).toEqual({
      balance_cents: target.balance_cents,
      balance_date: target.balance_date,
    });
    const imported = await snapshot(client, target.id!);
    expect(imported).toHaveLength((before?.length ?? 0) + 201);
    for (const record of imported!.filter((entry) =>
      records.data!.some((row) => row.transaction_id === entry.id),
    )) {
      expect(record.confirmed_at).toBeNull();
      expect(record.payer_id).toBeNull();
    }
    await prepare(page, target.id!, content, 'CSV');
    await expect(
      page.getByText(/Este arquivo já possui um lote/).filter({ visible: true }),
    ).toBeVisible();
    expect(await snapshot(client, target.id!)).toEqual(imported);
    await page.goto(`/app/importacoes/${saved.id}`);
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await page.reload();
    await expect(page.getByText(/R\$\s120,95/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await page
      .locator('summary')
      .filter({ hasText: /^Gerenciar importação$/, visible: true })
      .click();
    const undo = page.getByRole('form', { name: 'Desfazer importação' }).filter({ visible: true });
    await expect(undo).toBeVisible();
    await page.setViewportSize({ width: 360, height: 800 });
    await undo.getByLabel('Motivo do desfazimento').fill('Desfazer lote sintético sem vínculos');
    await undo.getByLabel('Motivo do desfazimento').focus();
    await page.keyboard.press('Tab');
    await expect(
      undo.getByRole('button', { name: 'Revisar desfazimento', exact: true }),
    ).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      page
        .getByRole('dialog')
        .getByRole('heading', { name: 'Confirmar desfazimento da importação', exact: true }),
    ).toBeFocused();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    expect((await batch(client, target.id!, content)).state).toBe('COMPLETE');
    await undo.getByRole('button', { name: 'Revisar desfazimento', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByText('Esta importação foi desfeita. O histórico de origem continua disponível.', {
        exact: true,
      }),
    ).toBeVisible();
    expect(await snapshot(client, target.id!)).toEqual(before);
    const provenance = await client
      .from('import_rows_read')
      .select('id,import_undone_at', { count: 'exact' })
      .eq('batch_id', saved.id!);
    expect(provenance.count).toBe(201);
    expect(provenance.data?.every((row) => row.import_undone_at !== null)).toBe(true);
    const event = await client
      .from('audit_events')
      .select('id')
      .eq('entity_id', saved.id!)
      .eq('action', 'undo.file')
      .single();
    expect(event.error).toBeNull();
    await page.goto(`/app/configuracoes/historico/${event.data!.id}`);
    await expect(page.getByTestId('file-import-audit')).toContainText('Desfeita');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa('A');
  }
});

test('US-04-06 / CT-16,49: OFX sobreposto mantém FITID por conta e datas da origem', async ({
  page,
  context,
}) => {
  const client = await privateSession(context, 'A');
  try {
    const target = await account(client, 'Conta para OFX sintético A');
    const run = crypto.randomUUID();
    const original = readFileSync(
      new URL('../fixtures/statements/bank.ofx', import.meta.url),
      'utf8',
    ).replaceAll('synthetic-', `${run}-`);
    const first = Buffer.from(original);
    const next = Buffer.from(
      original.replace(
        '</BANKTRANLIST>',
        `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20261110<TRNAMT>-5.00<FITID>${run}-3<NAME>Compra adicional sintética</STMTTRN></BANKTRANLIST>`,
      ),
    );
    await prepare(page, target.id!, first, 'OFX');
    await expect(
      page.getByText(/Conta informada no arquivo/).filter({ visible: true }),
    ).toBeVisible();
    await expect(page.getByTestId('preview-row-1').filter({ visible: true })).toContainText(
      '10/11/2026',
    );
    await expect(page.getByTestId('preview-row-2').filter({ visible: true })).toContainText(
      '09/11/2026',
    );
    await confirm(page, 'Importar OFX sintético inicial');
    const initial = await batch(client, target.id!, first);
    const before = await client
      .from('import_rows_read')
      .select('external_id,transaction_id')
      .eq('batch_id', initial.id!)
      .order('ordinal');
    expect(before.error).toBeNull();
    await prepare(page, target.id!, next, 'OFX');
    await confirm(page, 'Importar OFX sintético sobreposto');
    const renewed = await batch(client, target.id!, next);
    expect(renewed.inserted).toBe(1);
    expect(renewed.unchanged).toBe(2);
    const after = await client
      .from('import_rows_read')
      .select('external_id,transaction_id')
      .eq('batch_id', renewed.id!)
      .order('ordinal');
    expect(after.data?.slice(0, 2)).toEqual(before.data);
    await page.goto(`/app/importacoes/${initial.id}`);
    await page
      .locator('summary')
      .filter({ hasText: /^Gerenciar importação$/, visible: true })
      .click();
    await expect(page.getByRole('form', { name: 'Desfazer importação' })).toBeVisible();
    await page
      .getByLabel('Motivo do desfazimento')
      .filter({ visible: true })
      .fill('Conferir impedimento por arquivo sobreposto');
    await page.getByRole('button', { name: 'Revisar desfazimento', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: /lote|víncul|depend/ })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect((await batch(client, target.id!, first)).state).toBe('COMPLETE');
  } finally {
    await clearFixtureMfa('A');
  }
});
