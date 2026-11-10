import { test, expect } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';
import AxeBuilder from '@axe-core/playwright';

test('US-03-02: renda mensal é confirmada, calcula 70/30 e identifica projeção', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  await page.goto('/app/configuracoes/rendas?periodo=2036-11');
  await expect(page.getByRole('heading', { name: 'Rendas por competência' })).toBeVisible();
  const members = (
    await client.from('household_members').select('id,member_order').order('member_order')
  ).data!;
  for (let index = 0; index < 2; index++) {
    const card = page.getByTestId(`income-${members[index].id}`);
    await card.getByRole('button', { name: 'Editar renda' }).click();
    await card.getByLabel('Renda em reais').fill(index === 0 ? '7.000,00' : '3.000,00');
    await card.getByLabel('Motivo da confirmação').fill('Renda sintética para teste');
    await card.getByRole('button', { name: 'Revisar renda' }).click();
    await expect(page.getByRole('dialog')).toContainText(
      'Parcelas aprovadas e meses fechados não serão recalculados.',
    );
    await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(card.getByRole('button', { name: 'Editar renda' })).toBeVisible();
  }
  await expect(page.getByTestId('income-basis')).toContainText('70,00%');
  await expect(page.getByTestId('income-basis')).toContainText('30,00%');
  const basis = (await client.rpc('read_income_basis', { p_period: '2036-11-01' })).data;
  expect(basis).toMatchObject({ status: 'confirmed', weights: ['700000', '300000'] });
  const rawIncome = await client.from('income_periods').select('cents');
  expect(rawIncome.error).not.toBeNull();
  expect(rawIncome.data).toBeNull();
  await page.getByRole('link', { name: 'Histórico de rendas' }).click();
  await expect(page.getByLabel('Tipo de alteração')).toHaveValue('income.confirm');
  await page.getByRole('table').getByRole('link', { name: 'Ver alteração' }).first().click();
  await expect(page.getByText('Renda confirmada após a alteração')).toBeVisible();
  await expect(page.getByTestId('income-after')).toContainText(/R\$\s3.000,00/);
  await page.goto('/app/configuracoes/rendas?periodo=2036-12');
  await expect(page.getByTestId('income-basis')).toContainText('Projeção');
  await expect(page.getByTestId('income-basis')).toContainText('11/2036');
  await expect(page.getByTestId('income-basis')).toContainText('Fechamento exige revisão');
  await page.getByRole('button', { name: 'Ocultar valores' }).click();
  await expect(page.getByTestId('income-basis').filter({ visible: true })).not.toContainText(
    '70,00%',
  );
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(page).toHaveTitle('Finanças do Casal');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  await clearFixtureMfa();
});

test('US-03-02 / FIN-60: conflito preserva edição; retry concorrente grava um evento', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const member = (
    await client.from('household_members').select('id').eq('member_order', 0).single()
  ).data!;
  const period = '2037-02-01';
  const current = (
    await client
      .from('income_periods_read')
      .select('version')
      .eq('member_id', member.id)
      .eq('period', period)
      .maybeSingle()
  ).data;
  const seed = await client.rpc('set_income_period', {
    p_member: member.id,
    p_period: period,
    p_cents: '100000',
    p_version: current?.version ?? 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Preparar conflito sintético',
    p_confirmed: true,
  });
  expect(seed.data).toMatchObject({ ok: true });
  const version = (seed.data as { version: number }).version;
  await page.goto('/app/configuracoes/rendas?periodo=2037-02');
  const card = page.getByTestId(`income-${member.id}`);
  await card.getByRole('button', { name: 'Editar renda' }).click();
  await card.getByLabel('Renda em reais').fill('2.000,00');
  await card.getByLabel('Motivo da confirmação').fill('Preservar esta edição sintética');
  const remote = await client.rpc('set_income_period', {
    p_member: member.id,
    p_period: period,
    p_cents: '300000',
    p_version: version,
    p_key: crypto.randomUUID(),
    p_reason: 'Outro integrante confirmou renda',
    p_confirmed: true,
  });
  expect(remote.data).toMatchObject({ ok: true });
  await card.getByRole('button', { name: 'Revisar renda' }).click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Recarregue os dados');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(card.getByLabel('Renda em reais')).toHaveValue('2.000,00');
  await card.getByRole('button', { name: 'Recarregar dados sem perder edição' }).click();
  await expect(card.getByRole('status')).toContainText(
    'Dados atualizados. Sua edição foi preservada',
  );
  await expect(card.getByLabel('Motivo da confirmação')).toHaveValue(
    'Preservar esta edição sintética',
  );
  await card.getByRole('button', { name: 'Revisar renda' }).click();
  await expect(page.getByRole('dialog')).toContainText(/Renda atual confirmada:.*R\$\s3.000,00/);
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(card.getByRole('button', { name: 'Editar renda' })).toBeVisible();
  const args = {
    p_member: member.id,
    p_period: period,
    p_cents: '200000',
    p_version: version + 2,
    p_key: crypto.randomUUID(),
    p_reason: 'Retry concorrente sintético',
    p_confirmed: true,
  };
  const responses = await Promise.all([
    client.rpc('set_income_period', args),
    client.rpc('set_income_period', args),
  ]);
  expect(responses[0].data).toMatchObject({ ok: true, version: version + 3 });
  expect(responses[1].data).toEqual(responses[0].data);
  const correlationId = (responses[0].data as { correlationId: string }).correlationId;
  const events = await client
    .from('audit_events')
    .select('id', { count: 'exact' })
    .eq('correlation_id', correlationId);
  expect(events.count).toBe(1);
  await clearFixtureMfa();
});
