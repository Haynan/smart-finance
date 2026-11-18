import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { clearFixtureMfa, privateSession } from './local-auth';
import { parseResult } from '../../src/server/commands/result';

test('US-07-01 @a11y: registra cobrança variável sem alterar a estimativa', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const description = `Energia sintética ${suffix}`;
    const member = await client.from('my_membership').select('member_id').single();
    expect(member.error).toBeNull();
    const categoryResponse = await client.rpc('create_category', {
      p_payload: { name: `Serviços ${suffix}`, kind: 'CONSUMPTION' },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Categoria sintética para recorrência',
    });
    const category = parseResult(categoryResponse.data, z.object({ id: z.uuid() }));
    if (!category.ok || !member.data?.member_id)
      throw new Error('Fixture da recorrência indisponível.');

    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/compromissos?periodo=2058-11');
    await page.getByRole('link', { name: 'Recorrências', exact: true }).click();
    await page.getByRole('link', { name: 'Nova recorrência', exact: true }).click();

    const next = page.getByRole('button', { name: 'Avançar', exact: true });
    await next.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Nome', { exact: true })).toBeFocused();
    await page.getByLabel('Nome', { exact: true }).fill(description);
    await page.getByLabel('Tipo', { exact: true }).selectOption('VARIABLE');
    await page.getByLabel('Categoria', { exact: true }).selectOption(category.data.id);
    await next.click();
    await expect(page.getByRole('heading', { name: 'Agenda' })).toBeFocused();
    await expect(page.getByLabel('Primeira competência', { exact: true })).toHaveValue('11/2058');
    await page.getByLabel('Primeiro vencimento', { exact: true }).fill('30/11/2058');
    await next.click();
    await page.getByLabel(/Estimativa por ocorrência/).fill('130,55');
    await page
      .getByLabel('Responsável operacional', { exact: true })
      .selectOption(member.data.member_id);
    await page
      .getByLabel('Titularidade do gasto', { exact: true })
      .selectOption(member.data.member_id);
    await page.getByLabel('Rateio', { exact: true }).selectOption('HALF');
    await next.click();
    await page.getByRole('button', { name: 'Criar recorrência', exact: true }).click();
    await expect(page).toHaveURL(/\/recorrencias\/[0-9a-f-]{36}(?:\?|$)/);
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();

    const id = new URL(page.url()).pathname.split('/').pop()!;
    const initial = await client
      .from('recurrences_read')
      .select('kind,expense_owner_id,regular_cents,estimated_cents,version')
      .eq('id', id)
      .single();
    expect(initial.error).toBeNull();
    expect(initial.data).toEqual({
      kind: 'VARIABLE',
      expense_owner_id: member.data.member_id,
      regular_cents: null,
      estimated_cents: '13055',
      version: 1,
    });

    const reason = `Cobrança sintética de novembro ${suffix}`;
    await page.getByLabel('Competência da cobrança', { exact: true }).fill('11/2058');
    await page.getByLabel(/Valor da cobrança/).fill('149,33');
    await page
      .getByRole('region', { name: 'Cobrança variável' })
      .getByLabel('Justificativa', { exact: true })
      .fill(reason);
    await page.getByRole('button', { name: 'Registrar cobrança', exact: true }).click();
    await expect(page.getByText('Cobrança registrada.', { exact: true })).toBeFocused();
    await expect(
      page.getByRole('list', { name: 'Cobranças por competência' }).getByText(/R\$\s*149,33/),
    ).toBeVisible();
    await expect(
      page
        .getByText(/R\$\s*130,55/)
        .filter({ visible: true })
        .first(),
    ).toBeVisible();

    const [recurrence, charges] = await Promise.all([
      client
        .from('recurrences_read')
        .select('regular_cents,estimated_cents,version')
        .eq('id', id)
        .single(),
      client.from('recurrence_charges_read').select('period,cents').eq('recurrence_id', id),
    ]);
    expect(recurrence.error).toBeNull();
    expect(charges.error).toBeNull();
    expect(recurrence.data).toEqual({ regular_cents: null, estimated_cents: '13055', version: 2 });
    expect(charges.data).toEqual([{ period: '2058-11-01', cents: '14933' }]);

    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );

    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByText(/R\$\s*(149,33|130,55)/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await page.goto('/app/configuracoes?tipo=recurrence.charge&periodo=2058-11');
    const event = page.getByRole('listitem').filter({ hasText: reason });
    await expect(event).toContainText('Cobrança recorrente registrada');
    await event.getByRole('link', { name: /Ver alteração de/ }).click();
    await expect(page.getByRole('main').getByText(/R\$\s*149,33/)).toBeVisible();
    await page.getByRole('link', { name: 'Ver recorrência', exact: true }).click();
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    const creationAudit = await client
      .from('audit_events')
      .select('id')
      .eq('action', 'recurrence.create')
      .eq('entity_id', id)
      .single();
    expect(creationAudit.error).toBeNull();
    await page.goto(`/app/configuracoes/historico/${creationAudit.data?.id}`);
    await expect(page.getByText('Estimativa por ocorrência', { exact: true })).toBeVisible();
  } finally {
    await clearFixtureMfa();
  }
});

test('US-07-02 @a11y: revisa vigência e mantém âncora, previsão original e parcelas em aberto', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const description = 'Assinatura sintética ' + suffix;
    const created = z.object({ id: z.uuid() });
    const member = await client.from('my_membership').select('member_id').single();
    const category = parseResult(
      (
        await client.rpc('create_category', {
          p_payload: { name: 'Assinatura ' + suffix, kind: 'CONSUMPTION' },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Categoria sintética do reajuste',
        })
      ).data,
      created,
    );
    if (!category.ok || !member.data?.member_id)
      throw new Error('Fixture de reajuste indisponível.');
    const recurrence = parseResult(
      (
        await client.rpc('create_recurrence', {
          p_payload: {
            description,
            kind: 'ADJUSTABLE',
            categoryId: category.data.id,
            accountId: null,
            expenseOwnerId: null,
            operationalPayerId: member.data.member_id,
            firstPeriod: '2056-01-01',
            firstDueDate: '2056-01-31',
            intervalMonths: 1,
            occurrenceCount: 3,
            regularCents: '10000',
            responsibility: { mode: 'HALF' },
          },
          p_key: crypto.randomUUID(),
        })
      ).data,
      created,
    );
    if (!recurrence.ok) throw new Error('Recorrência sintética indisponível.');
    const id = recurrence.data.id;
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/compromissos/recorrencias/' + id + '?periodo=2056-02');
    await expect(page.getByRole('heading', { name: description, exact: true })).toBeVisible();
    await expect(page.getByText(/Fim da geração em 03\/2056.*31\/03\/2056/)).toBeVisible();
    const occurrences = page.getByRole('list', { name: 'Ocorrências da recorrência' });
    await expect(occurrences.getByRole('listitem')).toHaveCount(3);
    const february = occurrences.getByRole('listitem').filter({ hasText: '02/2056' });
    await expect(february).toContainText('29/02/2056');
    await expect(occurrences.getByRole('listitem').filter({ hasText: '03/2056' })).toContainText(
      '31/03/2056',
    );

    const form = page.getByRole('region', { name: 'Revisar recorrência' });
    await form.getByLabel('Tipo de revisão', { exact: true }).selectOption('AMOUNT');
    await form.getByLabel('Competência da revisão', { exact: true }).fill('02/2056');
    const newValue = form.getByLabel(/Novo valor regular/);
    await newValue.fill('125,00');
    await form.getByLabel('Justificativa', { exact: true }).fill('Reajuste sintético ' + suffix);
    const preview = form.getByRole('button', { name: 'Prévia da revisão', exact: true });
    await preview.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('heading', { name: 'Confirmar revisão da recorrência' }),
    ).toBeFocused();
    await expect(dialog.getByText(/Vigência desde 02\/2056/)).toBeVisible();
    await expect(
      dialog.getByRole('list', { name: 'Efeito nas ocorrências' }).getByRole('listitem'),
    ).toHaveCount(2);
    await page.keyboard.press('Escape');
    await expect(preview).toBeFocused();
    await expect(newValue).toHaveValue('125,00');
    await preview.click();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(form.getByText('Alteração registrada.', { exact: true })).toBeVisible();
    await expect(preview).toBeFocused();
    await expect(february).toContainText('Valor original');
    await expect(february).toContainText(/R\$\s*125,00/);

    const rows = await client
      .from('recurrence_occurrences_read')
      .select(
        'period,original_due_date,due_date,original_amount_cents,regular_cents,paid_cents,payment_status',
      )
      .eq('recurrence_id', id)
      .order('period');
    expect(rows.error).toBeNull();
    expect(rows.data).toEqual(
      [
        ['2056-01-01', '2056-01-31', '10000'],
        ['2056-02-01', '2056-02-29', '12500'],
        ['2056-03-01', '2056-03-31', '12500'],
      ].map(([period, due, amount]) => ({
        period,
        original_due_date: due,
        due_date: due,
        original_amount_cents: '10000',
        regular_cents: amount,
        paid_cents: '0',
        payment_status: 'PLANNED',
      })),
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      360,
    );

    const event = await client
      .from('audit_events')
      .select('id')
      .eq('entity_id', id)
      .eq('action', 'recurrence.revise')
      .single();
    expect(event.error).toBeNull();
    await page.goto('/app/configuracoes/historico/' + event.data?.id + '?ocultar=1');
    await expect(page.getByRole('link', { name: 'Ver recorrência', exact: true })).toBeVisible();
    await expect(page.getByText(/R\$\s*(100|125),00|25,00%/)).toHaveCount(0);
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).click();
    await expect(
      page.getByRole('list', { name: 'Efeito nas ocorrências' }).getByRole('listitem'),
    ).toHaveCount(2);
    await expect(page.getByText(/Variação de 25,00%/)).toBeVisible();
  } finally {
    await clearFixtureMfa();
  }
});
