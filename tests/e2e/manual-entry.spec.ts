import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { privateSession, clearFixtureMfa } from './local-auth';

test('US-03-04: espécie conjunta, pagador explícito e categoria arquivada com histórico preservado', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const members = (
    await client.from('household_members').select('id,member_order').order('member_order')
  ).data!;
  const suffix = crypto.randomUUID().slice(0, 8);
  const accountName = `Espécie sintética ${suffix}`;
  const categoryName = `Consumo sintético ${suffix}`;
  const description = `Saída sintética ${suffix}`;
  await page.goto('/app/contas?periodo=2039-03&perspectiva=b');
  await page
    .locator('summary')
    .filter({ hasText: /^Nova conta$/ })
    .click();
  const account = page.getByRole('form', { name: 'Nova conta manual' });
  await account.getByLabel('Nome da conta').fill(accountName);
  await account.getByLabel('Tipo da conta').selectOption('CASH');
  await account.getByLabel('Titularidade').selectOption('JOINT');
  await account.getByLabel('Motivo do cadastro').fill('Conta sintética para testes');
  await account.getByRole('button', { name: 'Criar conta' }).click();
  await expect(
    page
      .getByRole('table', { name: 'Contas cadastradas' })
      .getByRole('cell', { name: accountName, exact: true }),
  ).toBeVisible();
  await page
    .locator('summary')
    .filter({ hasText: /^Nova categoria$/ })
    .click();
  const category = page.getByRole('form', { name: 'Nova categoria' });
  await category.getByLabel('Nome da categoria').fill(categoryName);
  await category.getByLabel('Grupo da categoria').selectOption('CONSUMPTION');
  await category.getByLabel('Motivo do cadastro').fill('Categoria sintética para testes');
  await category.getByRole('button', { name: 'Criar categoria' }).click();
  await expect(
    page
      .getByRole('table', { name: 'Categorias cadastradas' })
      .getByRole('cell', { name: categoryName, exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'Novo lançamento manual' }).click();
  await page.getByLabel('Conta do movimento').selectOption({ label: accountName });
  await page.getByLabel('Descrição do movimento').fill(description);
  await page.getByLabel('Data do movimento').fill('15/03/2039');
  await page.getByLabel('Valor em reais').fill('800,00');
  await page.getByLabel('Tipo econômico').selectOption('EXPENSE');
  await page.getByLabel('Categoria', { exact: true }).selectOption({ label: categoryName });
  await page.getByLabel('Responsável operacional').selectOption(members[1].id);
  await page.getByLabel('Motivo do registro').fill('Relato sintético de saída');
  await page.getByRole('button', { name: 'Revisar movimento' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Informe quem financiou' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByLabel('Pagador da saída').selectOption(members[0].id);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('button', { name: 'Revisar movimento' }).click();
  await expect(
    page.getByRole('dialog').getByRole('heading', { name: 'Confirmar registro do movimento' }),
  ).toBeFocused();
  await expect(page.getByRole('dialog')).toContainText('não confirma pagamento');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByLabel('Descrição do movimento')).toHaveValue(description);
  await page.getByRole('button', { name: 'Revisar movimento' }).click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhe do movimento' })).toBeVisible();
  await expect(page).toHaveURL(/perspectiva=b/);
  await page
    .locator('summary')
    .filter({ hasText: /^Conferir dados originais do lançamento$/ })
    .click();
  const summary = page.getByTestId('manual-summary');
  await expect(summary).toHaveCount(1);
  await expect(summary.getByText('Estado do movimento', { exact: true })).toBeVisible();
  await expect(summary.locator('dt:has-text("Estado do movimento") + dd')).toHaveText('Pendente');
  await expect(
    summary.getByText(
      'Registrar movimento não confirma pagamento nem altera a responsabilidade financeira.',
      { exact: true },
    ),
  ).toBeVisible();
  const movementId = new URL(page.url()).pathname.split('/').pop()!;
  const record = (
    await client
      .from('transactions_read')
      .select('status,payer_id,operational_member_id,category_id,cents')
      .eq('id', movementId)
      .single()
  ).data!;
  expect(record).toMatchObject({
    status: 'PENDING',
    payer_id: members[0].id,
    operational_member_id: members[1].id,
    cents: '80000',
  });
  await page.goto('/app/contas?periodo=2039-03');
  await page
    .locator('summary')
    .filter({ hasText: /^Arquivar ou reativar categorias$/ })
    .click();
  await page.getByRole('button', { name: `Arquivar ${categoryName}`, exact: true }).click();
  await expect(
    page.getByRole('button', { name: `Reativar ${categoryName}`, exact: true }),
  ).toBeVisible();
  await page.goto(`/app/lancamentos/${movementId}?periodo=2039-03`);
  await page
    .locator('summary')
    .filter({ hasText: /^Conferir dados originais do lançamento$/ })
    .click();
  await expect(summary).toContainText(`${categoryName} (arquivada)`);
  await page.getByRole('button', { name: 'Ocultar valores' }).click();
  await expect(summary).toHaveCount(1);
  await expect(summary).not.toContainText('800,00');
  await expect(page).toHaveURL(/ocultar=1/);
  await page.goto('/app/contas?periodo=2039-03&ocultar=1');
  await page.goBack();
  await expect(summary).toHaveCount(1);
  await expect(summary).not.toContainText('800,00');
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

test('US-03-04: vínculo parcial conserva responsabilidade, categoria é revalidada e retry concorrente não duplica', async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.name));
  const client = await privateSession(context);
  const members = (
    await client.from('household_members').select('id,member_order').order('member_order')
  ).data!;
  const suffix = crypto.randomUUID().slice(0, 8);
  const account = await client.rpc('create_manual_account', {
    p_payload: {
      name: `Espécie individual ${suffix}`,
      type: 'CASH',
      ownership: 'INDIVIDUAL',
      ownerId: members[1].id,
    },
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Conta sintética para vínculo',
  });
  const category = await client.rpc('create_category', {
    p_payload: { name: `Categoria do vínculo ${suffix}`, kind: 'CONSUMPTION' },
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Categoria sintética para vínculo',
  });
  expect(account.data).toMatchObject({ ok: true });
  expect(category.data).toMatchObject({ ok: true });
  const accountId = (account.data as { data: { id: string } }).data.id;
  const categoryId = (category.data as { data: { id: string } }).data.id;
  const payload = {
    description: `Consumo único ${suffix}`,
    period: '2040-03-01',
    dueDate: '2040-03-15',
    total: '80000',
    components: [
      { description: 'Item dividido', kind: 'BASE', cents: '80000', policy: { mode: 'HALF' } },
    ],
  };
  const preview = await client.rpc('preview_commitment', { p_payload: payload });
  expect(preview.data).toMatchObject({ ok: true });
  const purchase = await client.rpc('create_commitment', {
    p_payload: payload,
    p_preview: (preview.data as { data: never }).data,
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Consumo sintético aprovado',
  });
  expect(purchase.data).toMatchObject({ ok: true });
  const obligationId = (purchase.data as { data: { id: string } }).data.id;
  await page.goto(`/app/compromissos/${obligationId}?periodo=2040-03&perspectiva=b`);
  await page.getByRole('link', { name: 'Registrar movimento desta compra' }).click();
  await expect(page).toHaveURL(new RegExp(`obrigacao=${obligationId}`));
  await page.getByLabel('Conta do movimento').selectOption(accountId);
  await page.getByLabel('Descrição do movimento').fill(`Movimento parcial ${suffix}`);
  await page.getByLabel('Data do movimento').fill('15/03/2040');
  await page.getByLabel('Valor em reais').fill('400,00');
  await page.getByLabel('Tipo econômico').selectOption('EXPENSE');
  await page.getByLabel('Pagador da saída').selectOption(members[0].id);
  await page.getByLabel('Responsável operacional').selectOption(members[1].id);
  await page.getByLabel('Categoria', { exact: true }).selectOption(categoryId);
  await page.getByLabel('Motivo do registro').fill('Vínculo parcial de consumo sintético');
  await page.getByRole('button', { name: 'Revisar movimento' }).click();
  await expect(page.getByRole('dialog').getByTestId('purchase-summary')).toContainText(
    /R\$\s400,00/,
  );
  const archived = await client.rpc('set_category_archived', {
    p_id: categoryId,
    p_archived: true,
    p_version: 1,
    p_key: crypto.randomUUID(),
    p_reason: 'Arquivamento concorrente sintético',
  });
  expect(archived.data).toMatchObject({ ok: true });
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('categoria ativa');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(page.getByLabel('Valor em reais')).toHaveValue('400,00');
  await page.getByLabel('Categoria', { exact: true }).selectOption('');
  await page.getByRole('button', { name: 'Revisar movimento' }).click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhe do movimento' })).toBeVisible();
  await expect(page.getByTestId('purchase-summary')).toContainText(payload.description);
  const movementId = new URL(page.url()).pathname.split('/').pop()!;
  const link = await client
    .from('transaction_obligation_links_read')
    .select('cents')
    .eq('transaction_id', movementId)
    .single();
  expect(link.data?.cents).toBe('40000');
  const total = await client
    .from('obligations_read')
    .select('id', { count: 'exact' })
    .eq('description', payload.description);
  expect(total.count).toBe(1);
  const recordPayload = {
    accountId,
    date: '2040-03-16',
    direction: 'OUT',
    cents: '1',
    description: `Retry sintético ${suffix}`,
    economicType: 'EXPENSE',
    payerId: members[0].id,
    operatorId: null,
    categoryId: null,
    obligationId,
  };
  const args = {
    p_payload: recordPayload,
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Concorrência sintética',
  };
  const [one, two] = await Promise.all([
    client.rpc('record_manual_entry', args),
    client.rpc('record_manual_entry', args),
  ]);
  expect(one.data).toMatchObject({ ok: true });
  expect(two.data).toEqual(one.data);
  const event = await client
    .from('audit_events')
    .select('id', { count: 'exact' })
    .eq('correlation_id', (one.data as { correlationId: string }).correlationId);
  expect(event.count).toBe(1);
  await page.getByRole('link', { name: 'Histórico de lançamentos' }).click();
  await expect(page.getByLabel('Tipo de alteração')).toHaveValue('transaction.manual');
  await page.getByRole('table').getByRole('link', { name: 'Ver alteração' }).first().click();
  await expect(page.getByTestId('manual-summary')).toContainText('Retry sintético');
  expect(errors).toEqual([]);
  await clearFixtureMfa();
});
