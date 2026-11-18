import { test, expect } from '@playwright/test';
import { z } from 'zod';
import { clearFixtureMfa, privateSession } from './local-auth';
import { parseResult } from '../../src/server/commands/result';

const created = z.object({ id: z.uuid() });

test('US-06-02 / CT-07: confirma R$ 1.200 em seis competências sem criar outro gasto', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const description = `Compra parcelada ${suffix}`;
    const reason = `Conferência do plano sintético ${suffix}`;
    const member = await client.from('my_membership').select('member_id').single();
    expect(member.data?.member_id).toBeTruthy();
    const [accountResponse, categoryResponse] = await Promise.all([
      client.rpc('create_manual_account', {
        p_payload: {
          name: `Cartão ${suffix}`,
          type: 'CREDIT_CARD',
          ownership: 'INDIVIDUAL',
          ownerId: member.data?.member_id,
        },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Cartão sintético para parcelas',
      }),
      client.rpc('create_category', {
        p_payload: { name: `Consumo ${suffix}`, kind: 'CONSUMPTION' },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Categoria sintética para parcelas',
      }),
    ]);
    const account = parseResult(accountResponse.data, created);
    const category = parseResult(categoryResponse.data, created);
    if (!account.ok || !category.ok)
      throw new Error('O cartão ou a categoria sintética não foi criado.');
    const before = await client.from('payments_read').select('id', { count: 'exact', head: true });
    expect(before.error).toBeNull();

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/contas?periodo=2058-12');
    await page.getByRole('link', { name: 'Compras parceladas', exact: true }).click();
    await page.getByRole('link', { name: 'Nova compra parcelada', exact: true }).click();
    await page.getByRole('combobox', { name: 'Cartão', exact: true }).selectOption(account.data.id);
    await page
      .getByRole('combobox', { name: 'Categoria', exact: true })
      .selectOption(category.data.id);
    await page.getByRole('textbox', { name: 'Descrição da compra', exact: true }).fill(description);
    await page.getByRole('textbox', { name: 'Data da compra', exact: true }).fill('20/11/2058');
    await page.getByRole('textbox', { name: 'Primeira competência', exact: true }).fill('12/2058');
    await page
      .getByRole('textbox', { name: 'Primeiro vencimento', exact: true })
      .fill('10/12/2058');
    await page.getByRole('textbox', { name: 'Total em reais', exact: true }).fill('1200,00');
    await page.getByLabel('Número de parcelas', { exact: true }).fill('6');
    await page
      .getByRole('combobox', { name: 'Responsabilidade', exact: true })
      .selectOption('HALF');
    await page.getByRole('textbox', { name: 'Motivo do registro', exact: true }).fill(reason);
    const trigger = page.getByRole('button', { name: 'Revisar parcelamento', exact: true });
    await trigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar parcelamento', exact: true }),
    ).toBeFocused();
    await expect(dialog).toContainText('Vencimento final 10/05/2059');
    await expect(dialog).toContainText(/R\$\s1\.200,00/);
    await expect(dialog).toContainText(/R\$\s200,00/);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await trigger.click();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Plano de compra registrado.', { exact: true })).toBeFocused();
    await page.getByRole('link', { name: 'Ver parcelamento registrado', exact: true }).click();
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    const planId = new URL(page.url()).pathname.split('/').pop()!;
    const actual = await client
      .from('obligations_read')
      .select('period,total')
      .eq('commitment_id', planId)
      .order('period');
    expect(actual.error).toBeNull();
    expect(actual.data).toEqual(
      ['2058-12-01', '2059-01-01', '2059-02-01', '2059-03-01', '2059-04-01', '2059-05-01'].map(
        (period) => ({ period, total: '20000' }),
      ),
    );
    const after = await client.from('payments_read').select('id', { count: 'exact', head: true });
    expect(after.error).toBeNull();
    expect(after.count).toBe(before.count);
    await expect(
      page.getByRole('list', { name: 'Parcelas da compra' }).getByRole('listitem'),
    ).toHaveCount(6);
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s1\.200,00/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole('link', { name: 'Ver parcela 1', exact: true }).click();
    await page.getByRole('link', { name: 'Histórico de parcelamentos', exact: true }).click();
    await expect(page).toHaveURL(/tipo=card_purchase\.create/);
    const event = page
      .getByRole('list', { name: 'Alterações registradas' })
      .getByRole('listitem')
      .filter({ hasText: reason });
    await expect(event).toContainText('Parcelamento registrado');
    await event.getByRole('link', { name: /Ver alteração de/ }).click();
    await expect(page.getByRole('main')).toContainText(description);
    await page.getByRole('link', { name: 'Ver parcelamento', exact: true }).click();
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    const purchaseName = `Parcela importada ${suffix}`;
    await page.goto('/app/importacoes/nova?periodo=2058-12');
    const form = page.getByRole('form', { name: 'Preparar importação de extrato' });
    await form.getByLabel('Conta do extrato').selectOption(account.data.id);
    await form.getByLabel('Formato do arquivo').selectOption('CSV');
    await form.getByLabel('Arquivo sintético').setInputFiles({
      name: 'cartao-sintetico.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(`Data;Descrição;Valor\n15/12/2058;${purchaseName};-200,00\n`),
    });
    await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
    await page.getByLabel('Motivo da importação').fill('Ingerir a primeira parcela sintética');
    await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
    ).toBeVisible();
    const movement = await client
      .from('review_transactions_read')
      .select('id,obligation_id')
      .eq('account_id', account.data.id)
      .eq('description', purchaseName)
      .single();
    expect(movement.error).toBeNull();
    expect(movement.data?.obligation_id).toBeNull();

    const planPath = `/app/contas/parcelamentos/${planId}`;
    await page.goto(`${planPath}?periodo=2058-12`);
    const matchLink = page.getByRole('link', {
      name: 'Conferir referência da parcela 1',
      exact: true,
    });
    const matchPath = await matchLink.getAttribute('href');
    expect(matchPath).toBeTruthy();
    await matchLink.click();
    const candidates = page.getByRole('list', { name: 'Lançamentos candidatos' });
    await expect(candidates).toContainText('Número da parcela não confirmado');
    await candidates
      .getByRole('button', { name: `Selecionar ${purchaseName}`, exact: true })
      .click();
    await page.getByLabel('Motivo do registro').fill('A origem corresponde à primeira parcela');
    await page.getByRole('button', { name: 'Revisar vínculo', exact: true }).click();
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar vínculo da parcela', exact: true }),
    ).toBeFocused();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Vínculo registrado.', { exact: true })).toBeFocused();
    const linked = await client
      .from('transaction_obligation_links_read')
      .select('obligation_id,cents')
      .eq('transaction_id', movement.data!.id)
      .single();
    expect(linked.error).toBeNull();
    expect(linked.data?.cents).toBe('20000');
    const linkedPart = await client
      .from('card_purchase_occurrences_read')
      .select('effective_obligation_id')
      .eq('commitment_id', planId)
      .eq('sequence', 1)
      .single();
    expect(linkedPart.error).toBeNull();
    expect(linked.data?.obligation_id).toBe(linkedPart.data?.effective_obligation_id);
    const obligations = await client
      .from('obligations_read')
      .select('period,total')
      .eq('commitment_id', planId)
      .order('period');
    expect(obligations.error).toBeNull();
    expect(obligations.data).toEqual(actual.data);
    await page.goto(matchPath!);
    await expect(
      page.getByRole('link', { name: 'Ver lançamento vinculado', exact: true }),
    ).toBeVisible();
    await page.getByLabel('Motivo do registro').fill('Liberar apenas a referência sintética');
    await page.getByRole('button', { name: 'Revisar liberação', exact: true }).click();
    await expect(
      dialog.getByRole('heading', { name: 'Remover referência', exact: true }),
    ).toBeFocused();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Referência liberada.', { exact: true })).toBeFocused();
    const preserved = await client
      .from('transaction_obligation_links_read')
      .select('obligation_id,cents')
      .eq('transaction_id', movement.data!.id)
      .single();
    expect(preserved.error).toBeNull();
    expect(preserved.data).toEqual(linked.data);
    await page.goto(
      `/app/lancamentos/novo?periodo=2058-12&obrigacao=${preserved.data!.obligation_id}`,
    );
    const movementAccount = page.getByRole('combobox', { name: 'Conta do movimento', exact: true });
    await expect(movementAccount).toHaveValue(account.data.id);
    await expect(movementAccount.getByRole('option')).toHaveCount(2);
  } finally {
    await clearFixtureMfa();
  }
});
