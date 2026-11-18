import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { formatCivil } from '../../src/domain/dates/civil';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

const identified = z.object({ id: z.uuid() });

function daysFromToday(offset: number) {
  const date = new Date();
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

test('US-08-01 @a11y: confere candidatos empatados e procura fora da janela sem dar baixa', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const bill = 'Manutenção sintética ' + suffix;
    const alias = 'Serviço no extrato ' + suffix;
    const due = daysFromToday(-12);
    const farDate = daysFromToday(-20);
    const period = due.slice(0, 7);
    const user = await client.from('my_membership').select('member_id').single();
    expect(user.error).toBeNull();

    const account = parseResult(
      (
        await client.rpc('create_manual_account', {
          p_payload: {
            name: 'Banco sintético ' + suffix,
            type: 'BANK',
            ownership: 'INDIVIDUAL',
            ownerId: user.data?.member_id,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Preparar conta sintética de conciliação',
        })
      ).data,
      identified,
    );
    const category = parseResult(
      (
        await client.rpc('create_category', {
          p_payload: { name: bill, kind: 'CONSUMPTION' },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Preparar categoria sintética de conciliação',
        })
      ).data,
      identified,
    );
    if (!account.ok || !category.ok) throw new Error('Fixture de conciliação indisponível.');

    const recurrence = parseResult(
      (
        await client.rpc('create_recurrence', {
          p_payload: {
            description: bill,
            kind: 'FIXED',
            categoryId: category.data.id,
            accountId: account.data.id,
            operationalPayerId: user.data?.member_id,
            firstPeriod: period + '-01',
            firstDueDate: due,
            intervalMonths: 1,
            occurrenceCount: 1,
            regularCents: '40000',
            responsibility: { mode: 'HALF' },
          },
          p_key: crypto.randomUUID(),
        })
      ).data,
      identified,
    );
    if (!recurrence.ok) throw new Error('Recorrência sintética indisponível.');
    const start = await client
      .from('calendar_occurrences_read')
      .select('obligation_id,paid_cents')
      .eq('recurrence_id', recurrence.data.id)
      .single();
    expect(start.data?.paid_cents).toBe('0');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/importacoes/nova');
    const form = page.getByRole('form', { name: 'Preparar importação de extrato' }).filter({
      visible: true,
    });
    await form.getByLabel('Conta do extrato').selectOption(account.data.id);
    await form.getByLabel('Formato do arquivo').selectOption('CSV');
    const csv = [
      'Data;Descrição;Valor',
      formatCivil(due) + ';' + alias + ';-410,00',
      formatCivil(due) + ';' + alias + ';-390,00',
      formatCivil(farDate) + ';' + alias + ';-425,00',
    ].join('\n');
    await form.getByLabel('Arquivo sintético').setInputFiles({
      name: 'extrato-sintetico.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csv),
    });
    await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
    await page
      .getByLabel('Motivo da importação')
      .filter({ visible: true })
      .fill('Extrato sintético');
    await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
    ).toBeVisible();

    await page.goto('/app/conciliacao?periodo=' + period);
    await expect(page.getByRole('heading', { name: 'Conciliação', exact: true })).toBeVisible();
    const source = page.getByRole('link', { name: 'Conferir pagamentos: ' + bill });
    await source.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Conferir pagamentos', exact: true, level: 1 }),
    ).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Obrigação', exact: true }).getByText(bill, { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText('Nenhuma correspondência sugerida na janela inicial.'),
    ).toBeVisible();

    const history = page.getByRole('form', { name: 'Buscar no histórico', exact: true });
    await history.getByLabel('Conta').selectOption(account.data.id);
    await history.getByLabel('Descrição do movimento').fill(alias);
    await history.getByRole('button', { name: 'Buscar no histórico', exact: true }).click();
    const choices = page.getByRole('radio', { name: alias, exact: true });
    await expect(choices).toHaveCount(3);
    await expect(choices.first()).not.toBeChecked();
    await choices.first().check();
    await page.getByLabel('Tipo de evidência').selectOption('ALIAS');
    await page
      .getByRole('region', { name: 'Evidência da correspondência', exact: true })
      .getByLabel('Justificativa', { exact: true })
      .fill('Identificação explícita de alias sintético');
    await page.getByRole('button', { name: 'Prévia da evidência', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirmar evidência da correspondência' });
    await expect(dialog.getByRole('heading')).toBeFocused();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();

    await expect(page.getByText('Alteração registrada.', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Voltar às sugestões', exact: true }).click();
    await expect(page.getByText('Empate na pontuação', { exact: true })).toHaveCount(2);
    const factors = page.getByText('Fatores da correspondência', { exact: true });
    await expect(factors).toHaveCount(2);
    await factors.first().focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByText('Alias de descrição aprovado', { exact: true }).first(),
    ).toBeVisible();
    await expect(page.getByText(/R\$\s*425,00/)).toHaveCount(0);

    await history.getByLabel('Data inicial').fill(formatCivil(farDate));
    await history.getByLabel('Data final').fill(formatCivil(farDate));
    await history.getByLabel('Descrição do movimento').fill(alias);
    await history.getByRole('button', { name: 'Buscar no histórico', exact: true }).click();
    await expect(choices).toHaveCount(1);
    await expect(page.getByText(/R\$\s*425,00/).first()).toBeVisible();
    await choices.first().check();
    await expect(page.getByRole('heading', { name: 'Diferença a explicar' })).toBeVisible();
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s*425,00/)).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Diferença a explicar' })).toHaveCount(0);
    await expect(page.evaluate(() => document.documentElement.scrollWidth)).resolves.toBe(360);
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    const after = await client
      .from('calendar_occurrences_read')
      .select('obligation_id,paid_cents')
      .eq('recurrence_id', recurrence.data.id)
      .single();
    expect(after.data).toEqual(start.data);
  } finally {
    await clearFixtureMfa();
  }
});
