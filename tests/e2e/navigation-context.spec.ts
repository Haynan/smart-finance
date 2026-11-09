import { test, expect } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';

async function purchase(client: Awaited<ReturnType<typeof privateSession>>, description: string) {
  const payload = {
    description,
    period: '2051-07-01',
    dueDate: '2051-07-15',
    total: '12345',
    components: [
      { description: 'Consumo sintético', kind: 'BASE', cents: '12345', policy: { mode: 'HALF' } },
    ],
  };
  const preview = await client.rpc('preview_commitment', { p_payload: payload });
  expect(preview.data).toMatchObject({ ok: true });
  const saved = await client.rpc('create_commitment', {
    p_payload: payload,
    p_preview: (preview.data as { data: never }).data,
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Fixture sintética de navegação',
  });
  expect(saved.data).toMatchObject({ ok: true });
  return (saved.data as { data: { id: string } }).data.id;
}

test('US-02-01 / revisão Astra: ocultação acompanha links financeiros, histórico e recarga', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const id = await purchase(client, `Privacidade sintética ${crypto.randomUUID().slice(0, 8)}`);
    const detail = `/app/compromissos/${id}?periodo=2051-07&perspectiva=b`;
    await page.goto(detail);
    await page.getByRole('button', { name: 'Ocultar valores' }).click();
    await expect(page).toHaveURL(/ocultar=1/);
    const history = page.getByRole('link', { name: 'Histórico de compras' });
    await expect(history).toHaveAttribute('href', /ocultar=1/);
    await history.click();
    await expect(
      page.getByRole('heading', { name: 'Histórico de alterações', exact: true }),
    ).toBeVisible();
    await expect.soft(page).toHaveURL(/ocultar=1/);
    await page.reload();
    await expect
      .soft(page.getByRole('button', { name: 'Mostrar valores' }))
      .toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('table').getByRole('link', { name: 'Ver alteração' }).first().click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe da alteração', exact: true }),
    ).toBeVisible();
    await expect.soft(page.getByText(/R\$\s123,45/, { exact: true })).toHaveCount(0);
    await page.goto(`${detail}&ocultar=1`);
    await page.getByRole('button', { name: 'Mostrar valores' }).click();
    await expect(page).toHaveURL(/ocultar=0/);
    const back = page.getByRole('link', { name: 'Voltar às compras' });
    await expect.soft(back).not.toHaveAttribute('href', /ocultar=1/);
    await back.click();
    await expect(
      page.getByRole('heading', { name: 'Compras por competência', exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect
      .soft(page.getByRole('button', { name: 'Ocultar valores' }))
      .toHaveAttribute('aria-pressed', 'false');
  } finally {
    await clearFixtureMfa();
  }
});

test('US-02-01 / revisão Astra: filtro do histórico envia a ocultação atual', async ({
  page,
  context,
}) => {
  await privateSession(context);
  try {
    await page.goto('/app/configuracoes?tipo=commitment.create&ordem=asc&ocultar=0');
    const filters = page.locator('form.history-filters').filter({ visible: true });
    await page.getByRole('button', { name: 'Ocultar valores' }).click();
    await expect(page.getByRole('button', { name: 'Mostrar valores' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(filters.locator('input[name="ocultar"]')).toHaveValue('1');
    await filters.getByLabel('Ordenação').selectOption('desc');
    await Promise.all([
      page.waitForURL(/ordem=desc/, { waitUntil: 'load' }),
      filters.getByRole('button', { name: 'Filtrar histórico' }).click(),
    ]);
    await expect(page).toHaveURL(/ocultar=1/);
    await expect(page.getByRole('button', { name: 'Mostrar valores' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByRole('button', { name: 'Mostrar valores' }).click();
    await expect(page.getByRole('button', { name: 'Ocultar valores' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(filters.locator('input[name="ocultar"]')).toHaveValue('0');
    await filters.getByLabel('Ordenação').selectOption('asc');
    await Promise.all([
      page.waitForURL(/ordem=asc/, { waitUntil: 'load' }),
      filters.getByRole('button', { name: 'Filtrar histórico' }).click(),
    ]);
    await expect(page).not.toHaveURL(/ocultar=1/);
    await expect(page.getByRole('button', { name: 'Ocultar valores' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  } finally {
    await clearFixtureMfa();
  }
});

test('US-03-03 / revisão Astra: detalhe retorna à segunda página de compras com os filtros', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    for (let index = 0; index < 21; index++)
      await purchase(client, `Página sintética ${index} ${crypto.randomUUID().slice(0, 8)}`);
    await page.goto('/app/compromissos?periodo=2051-07&perspectiva=b&pagina=2');
    const detail = page.getByRole('link', { name: /^Ver compra\s*:/ }).first();
    await expect(detail).toHaveAttribute('href', /pagina=2/);
    await detail.click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe da compra', exact: true }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Voltar às compras' }).click();
    await expect(page).toHaveURL(/pagina=2/);
    await expect(page).toHaveURL(/periodo=2051-07/);
    await expect(page).toHaveURL(/perspectiva=b/);
  } finally {
    await clearFixtureMfa();
  }
});
