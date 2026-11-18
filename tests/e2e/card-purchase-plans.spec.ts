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
    await page
      .getByRole('textbox', { name: 'Motivo do registro', exact: true })
      .fill('Conferência do plano sintético');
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
  } finally {
    await clearFixtureMfa();
  }
});
