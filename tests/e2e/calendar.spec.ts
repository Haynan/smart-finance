import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { formatCivil } from '../../src/domain/dates/civil';
import { sourceDate } from '../../src/domain/dates/calendar';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

test('US-07-03 @a11y: lista e calendário usam o mesmo vencimento e preservam a baixa pendente', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const description = 'Serviço sintético ' + suffix;
    const created = z.object({ id: z.uuid() });
    const today = sourceDate(new Date().toISOString(), 'instant').civil;
    const yesterday = new Date(today + 'T00:00:00Z');
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const due = yesterday.toISOString().slice(0, 10);
    const period = due.slice(0, 7);
    const member = await client.from('my_membership').select('member_id').single();
    const category = parseResult(
      (
        await client.rpc('create_category', {
          p_payload: { name: 'Serviço ' + suffix, kind: 'CONSUMPTION' },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Base sintética do calendário',
        })
      ).data,
      created,
    );
    if (!category.ok || !member.data?.member_id)
      throw new Error('Fixture do calendário indisponível.');
    const recurrence = parseResult(
      (
        await client.rpc('create_recurrence', {
          p_payload: {
            description,
            kind: 'FIXED',
            categoryId: category.data.id,
            operationalPayerId: member.data.member_id,
            firstPeriod: period + '-01',
            firstDueDate: due,
            intervalMonths: 1,
            occurrenceCount: 1,
            reminderDays: 5,
            regularCents: '12050',
            responsibility: { mode: 'HALF' },
          },
          p_key: crypto.randomUUID(),
        })
      ).data,
      created,
    );
    if (!recurrence.ok) throw new Error('Recorrência sintética indisponível.');
    const [occurrence, initialPayments] = await Promise.all([
      client
        .from('calendar_occurrences_read')
        .select('id,paid_cents,payment_status,reported_paid_on')
        .eq('recurrence_id', recurrence.data.id)
        .single(),
      client.from('payments_read').select('id', { count: 'exact', head: true }),
    ]);
    expect(occurrence.error).toBeNull();
    expect(initialPayments.error).toBeNull();
    expect(occurrence.data).toMatchObject({
      paid_cents: '0',
      payment_status: 'OPEN',
      reported_paid_on: null,
    });

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/compromissos?periodo=' + period);
    await page.getByRole('link', { name: 'Calendário', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Calendário', exact: true })).toBeVisible();
    const switcher = page.getByRole('navigation', { name: 'Visualização dos compromissos' });
    await expect(switcher.getByRole('link', { name: 'Lista', exact: true })).toHaveAttribute(
      'aria-current',
      'page',
    );
    const row = page
      .getByRole('list', { name: 'Vencimentos no período' })
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: description, exact: true }) });
    await expect(row).toContainText(/R\$\s*120,50/);
    await switcher.getByRole('link', { name: 'Calendário', exact: true }).click();
    const day = page
      .getByRole('table', { name: 'Dias do mês' })
      .getByRole('link', { name: new RegExp(formatCivil(due)) });
    await day.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Vencimentos de ' + formatCivil(due), exact: true }),
    ).toBeVisible();
    await expect(row).toContainText(/R\$\s*120,50/);
    await row.getByRole('link', { name: description, exact: true }).click();
    await expect(
      page.getByRole('heading', { name: description, exact: true, level: 1 }),
    ).toBeVisible();
    await expect(page.getByText('Pagamento não localizado', { exact: true })).toBeVisible();
    await expect(page.getByText(/Última sincronização do casal/)).toBeVisible();

    await page.getByLabel('Data do pagamento', { exact: true }).fill(formatCivil(due));
    await page.getByLabel(/Valor informado/).fill('101,23');
    await page
      .getByLabel('Justificativa', { exact: true })
      .fill('Pagamento sintético informado ' + suffix);
    await page.getByRole('button', { name: 'Informar pagamento', exact: true }).click();
    await expect(
      page.getByText('Pagamento informado. Aguardando conciliação.', { exact: true }),
    ).toBeVisible();

    const [after, finalPayments] = await Promise.all([
      client
        .from('calendar_occurrences_read')
        .select('paid_cents,payment_status,reported_paid_on,reported_cents')
        .eq('id', occurrence.data?.id ?? '')
        .single(),
      client.from('payments_read').select('id', { count: 'exact', head: true }),
    ]);
    expect(after.error).toBeNull();
    expect(finalPayments.error).toBeNull();
    expect(after.data).toEqual({
      paid_cents: '0',
      payment_status: 'OPEN',
      reported_paid_on: due,
      reported_cents: '10123',
    });
    expect(finalPayments.count).toBe(initialPayments.count);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s*(120,50|101,23)/)).toHaveCount(0);
  } finally {
    await clearFixtureMfa();
  }
});
