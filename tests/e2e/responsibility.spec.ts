import { test, expect, type BrowserContext } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { privateSession, clearFixtureMfa } from './local-auth';
import {
  approvalSchema,
  approvePurchase,
  purchaseSchema,
} from '../../src/domain/money/responsibility';

async function incomeSession(context: BrowserContext) {
  const client = await privateSession(context);
  const members = (
    await client.from('household_members').select('id,member_order').order('member_order')
  ).data!;
  for (let index = 0; index < 2; index++) {
    const row = (
      await client
        .from('income_periods_read')
        .select('version')
        .eq('member_id', members[index].id)
        .eq('period', '2039-01-01')
        .maybeSingle()
    ).data;
    const result = await client.rpc('set_income_period', {
      p_member: members[index].id,
      p_period: '2039-01-01',
      p_cents: index ? '300000' : '700000',
      p_version: row?.version ?? 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Renda sintética para compra',
      p_confirmed: true,
    });
    expect(result.data).toMatchObject({ ok: true });
  }
  return { client, members };
}

test('US-03-03: compra mista grava a mesma prévia e não confirma pagamento', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.name));
  const { client } = await incomeSession(context);
  await page.goto('/app/compromissos?periodo=2039-01&perspectiva=b');
  await page.getByRole('link', { name: 'Nova compra' }).click();
  await page.getByLabel('Descrição da compra').fill('Compra mista sintética');
  await page.getByLabel('Vencimento').fill('15/01/2039');
  await page.getByLabel('Total em reais').fill('800,00');
  await page.getByLabel('Motivo do registro').fill('Divisão sintética conferida');
  const first = page.getByTestId('component-0');
  await first.getByLabel('Descrição do componente').fill('Parte compartilhada');
  await first.getByLabel('Valor em reais').fill('600,00');
  await page.getByRole('button', { name: 'Adicionar componente' }).click();
  const second = page.getByTestId('component-1');
  await second.getByLabel('Descrição do componente').fill('Parte pessoal B');
  await second.getByLabel('Valor em reais').fill('200,00');
  await second.getByLabel('Responsabilidade').selectOption('PERSONAL_B');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('button', { name: 'Revisar compra' }).click();
  const heading = page
    .getByRole('dialog')
    .getByRole('heading', { name: 'Confirmar compra e responsabilidade' });
  await expect(heading).toBeFocused();
  await expect(heading).toBeInViewport();
  await expect(page.getByRole('dialog')).toContainText(/R\$\s420,00/);
  await expect(page.getByRole('dialog')).toContainText(/R\$\s380,00/);
  await expect(page.getByRole('dialog')).toContainText('não confirma pagamento');
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhe da compra' })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page).toHaveURL(/perspectiva=b/);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const row = (await client.from('obligations_read').select('snapshot').eq('id', id).single())
    .data!;
  const snapshot = approvalSchema.parse(row.snapshot);
  expect(snapshot.shares).toEqual(['42000', '38000']);
  expect(snapshot).toEqual(approvePurchase(snapshot, snapshot.incomeBasis!, snapshot.members));
  await page.getByRole('link', { name: 'Histórico de compras' }).click();
  await expect(page.getByLabel('Tipo de alteração')).toHaveValue('commitment.create');
  await page.getByRole('table').getByRole('link', { name: 'Ver alteração' }).first().click();
  await expect(page.getByTestId('purchase-summary')).toContainText('Compra mista sintética');
  await page.getByRole('button', { name: 'Ocultar valores' }).click();
  await expect(page.getByTestId('purchase-summary')).not.toContainText('420,00');
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(page).toHaveTitle('Finanças do Casal');
  expect(
    (
      await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze()
    ).violations,
  ).toEqual([]);
  expect(errors).toEqual([]);
  await clearFixtureMfa();
});

test('US-03-03: valores e percentuais customizados; retry concorrente não duplica compra', async ({
  page,
  context,
}) => {
  const { client } = await incomeSession(context);
  await page.goto('/app/compromissos/nova?periodo=2039-01');
  await page.getByLabel('Descrição da compra').fill('Rateio personalizado sintético');
  await page.getByLabel('Vencimento').fill('15/01/2039');
  await page.getByLabel('Total em reais').fill('1,01');
  await page.getByLabel('Motivo do registro').fill('Testar rateio personalizado');
  await page.getByLabel('Descrição do componente').fill('Item personalizado');
  await page.getByLabel('Valor em reais').fill('1,01');
  await page.getByLabel('Responsabilidade').selectOption('CUSTOM_AMOUNT');
  await page
    .getByLabel(/^Valor de /)
    .nth(0)
    .fill('0,50');
  await page
    .getByLabel(/^Valor de /)
    .nth(1)
    .fill('0,50');
  await page.getByRole('button', { name: 'Revisar compra' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Revise os componentes' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page
    .getByLabel(/^Valor de /)
    .nth(1)
    .fill('0,51');
  await page.getByRole('button', { name: 'Revisar compra' }).click();
  await expect(page.getByRole('dialog')).toContainText(/R\$\s0,51/);
  await page.getByRole('dialog').press('Escape');
  await page.getByLabel('Responsabilidade').selectOption('CUSTOM_PERCENT');
  await page
    .getByLabel(/^Percentual de /)
    .nth(0)
    .fill('25');
  await page
    .getByLabel(/^Percentual de /)
    .nth(1)
    .fill('75');
  await page.getByRole('button', { name: 'Revisar compra' }).click();
  await expect(page.getByRole('dialog')).toContainText(/R\$\s0,76/);
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhe da compra' })).toBeVisible();
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const snapshot = approvalSchema.parse(
    (await client.from('obligations_read').select('snapshot').eq('id', id).single()).data!.snapshot,
  );
  expect(snapshot.shares).toEqual(['25', '76']);
  const args = {
    p_payload: purchaseSchema.parse(snapshot),
    p_preview: snapshot,
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Retry concorrente sintético',
  };
  const results = await Promise.all([
    client.rpc('create_commitment', args),
    client.rpc('create_commitment', args),
  ]);
  expect(results[0].data).toMatchObject({ ok: true, version: 1 });
  expect(results[1].data).toEqual(results[0].data);
  const correlation = (results[0].data as { correlationId: string }).correlationId;
  expect(
    (
      await client
        .from('audit_events')
        .select('id', { count: 'exact' })
        .eq('correlation_id', correlation)
    ).count,
  ).toBe(1);
  await clearFixtureMfa();
});

test('US-03-03: centavo inválido bloqueia e conflito de renda preserva campos', async ({
  page,
  context,
}) => {
  const { client, members } = await incomeSession(context);
  await page.goto('/app/compromissos/nova?periodo=2039-01');
  await page.getByLabel('Descrição da compra').fill('Compra com conflito sintético');
  await page.getByLabel('Vencimento').fill('15/01/2039');
  await page.getByLabel('Total em reais').fill('100,01');
  await page.getByLabel('Motivo do registro').fill('Conferência sintética');
  await page.getByLabel('Descrição do componente').fill('Componente sintético');
  await page.getByLabel('Valor em reais').fill('100,00');
  await page.getByRole('button', { name: 'Revisar compra' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Revise os componentes' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel('Total em reais').fill('100,00');
  await page.getByRole('button', { name: 'Revisar compra' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const income = (
    await client
      .from('income_periods_read')
      .select('version')
      .eq('member_id', members[0].id)
      .eq('period', '2039-01-01')
      .single()
  ).data!;
  expect(
    (
      await client.rpc('set_income_period', {
        p_member: members[0].id,
        p_period: '2039-01-01',
        p_cents: '500000',
        p_version: income.version,
        p_key: crypto.randomUUID(),
        p_reason: 'Mudança sintética durante revisão',
        p_confirmed: true,
      })
    ).data,
  ).toMatchObject({ ok: true });
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Os dados mudaram');
  await page.getByRole('dialog').press('Escape');
  await expect(page.getByRole('button', { name: 'Revisar compra' })).toBeFocused();
  await expect(page.getByLabel('Descrição da compra')).toHaveValue('Compra com conflito sintético');
  await expect(page.getByLabel('Motivo do registro')).toHaveValue('Conferência sintética');
  await page.getByRole('button', { name: 'Revisar compra' }).click();
  await expect(page.getByRole('dialog')).toContainText(/R\$\s62,50/);
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhe da compra' })).toBeVisible();
  await clearFixtureMfa();
});
