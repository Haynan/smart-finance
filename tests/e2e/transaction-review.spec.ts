import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { parseResult } from '../../src/server/commands/result';
import { reviewPreviewSchema } from '../../src/domain/transaction-review';
import { privateSession, clearFixtureMfa } from './local-auth';

const createdSchema = z.object({ id: z.uuid() });

test('US-05-01: recibo persiste após RSC esvaziar a fila e atualizar o detalhe', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const account = parseResult(
      (
        await client.rpc('create_manual_account', {
          p_payload: {
            name: `Recibo sintético ${suffix}`,
            type: 'BANK',
            ownership: 'JOINT',
            ownerId: null,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Conta sintética para persistência do recibo',
        })
      ).data,
      createdSchema,
    );
    if (!account.ok) throw new Error('Conta sintética indisponível.');
    const movement = parseResult(
      (
        await client.rpc('record_manual_entry', {
          p_payload: {
            accountId: account.data.id,
            date: '2058-11-15',
            direction: 'IN',
            cents: '10000',
            description: `Entrada do recibo ${suffix}`,
            economicType: 'UNCLASSIFIED',
            payerId: null,
            operatorId: null,
            categoryId: null,
            obligationId: null,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Movimento sintético para recibo após atualização',
        })
      ).data,
      createdSchema,
    );
    if (!movement.ok) throw new Error('Movimento sintético indisponível.');
    await page.goto(`/app/lancamentos?periodo=2058-11&conta=${account.data.id}&revisao=UNREVIEWED`);
    await page
      .getByRole('checkbox', { name: `Selecionar Entrada do recibo ${suffix}`, exact: true })
      .check();
    await page.getByLabel('Tipo econômico da classificação').selectOption('INCOME');
    await page
      .getByLabel('Motivo da classificação')
      .fill('Confirmar classificação preservando recibo da fila');
    await page.getByRole('button', { name: 'Revisar classificação', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Página 1 de 1 · 0 registros · até 50 por página')).toBeVisible();
    const receipt = page.getByText(
      'Classificação registrada. Os pagamentos permanecem como estavam.',
      { exact: true },
    );
    await expect(receipt).toBeVisible();
    await expect(receipt).toBeFocused();
    await expect(
      page.getByRole('button', { name: 'Revisar classificação', exact: true }),
    ).toHaveCount(0);
    await page.goto(`/app/lancamentos/${movement.data.id}?periodo=2058-11`);
    await page
      .getByLabel('Motivo da classificação')
      .fill('Conferência adicional que mantém o recibo no detalhe');
    await page.getByRole('button', { name: 'Revisar classificação', exact: true }).click();
    const refresh = page.waitForResponse(
      (response) =>
        response.request().method() === 'GET' &&
        response.request().headers()['rsc'] === '1' &&
        new URL(response.url()).pathname === `/app/lancamentos/${movement.data.id}`,
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await (await refresh).finished();
    await expect(receipt).toBeVisible();
    await expect(page.getByLabel('Motivo da classificação')).toHaveValue(
      'Conferência adicional que mantém o recibo no detalhe',
    );
    await expect(
      page.getByRole('button', { name: 'Revisar classificação', exact: true }),
    ).toBeDisabled();
  } finally {
    await clearFixtureMfa();
  }
});
test('US-05-01 / CT-42: fila reúne importados, pagina filtros e classifica só os selecionados com prévia', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  try {
    const suffix = crypto.randomUUID().slice(0, 8);
    const membership = (await client.from('my_membership').select('member_id').single()).data!;
    const account = parseResult(
      (
        await client.rpc('create_manual_account', {
          p_payload: {
            name: `Revisão sintética ${suffix}`,
            type: 'BANK',
            ownership: 'INDIVIDUAL',
            ownerId: membership.member_id,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Conta sintética da fila de revisão',
        })
      ).data,
      createdSchema,
    );
    const category = parseResult(
      (
        await client.rpc('create_category', {
          p_payload: { name: `Consumo revisado ${suffix}`, kind: 'CONSUMPTION' },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Categoria sintética da fila de revisão',
        })
      ).data,
      createdSchema,
    );
    if (!account.ok || !category.ok) throw new Error('Fixture de revisão indisponível.');
    const longDescription = `https://untrusted.invalid/${'x'.repeat(425)}`;
    const file = Buffer.from(
      `Data;Descrição;Valor\n${Array.from({ length: 52 }, (_, index) => `15/11/2046;${index === 0 ? 'x' : index === 1 ? longDescription : `Compra revisão ${suffix} ${index}`};-100,00`).join('\n')}\n`,
    );
    await page.goto('/app/importacoes/nova');
    const form = page
      .getByRole('form', { name: 'Preparar importação de extrato' })
      .filter({ visible: true });
    await form.getByLabel('Conta do extrato').selectOption(account.data.id);
    await form
      .getByLabel('Arquivo sintético')
      .setInputFiles({ name: 'revisao-sintetica.csv', mimeType: 'text/csv', buffer: file });
    await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
    await page
      .getByLabel('Motivo da importação')
      .filter({ visible: true })
      .fill('Extrato sintético da revisão');
    await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
    ).toBeVisible();
    const records = await client
      .from('review_transactions_read')
      .select('id,description,version')
      .eq('account_id', account.data.id)
      .order('civil_date')
      .order('id');
    expect(records.error).toBeNull();
    expect(records.data).toHaveLength(52);
    const target = `/app/lancamentos?periodo=2046-11&conta=${account.data.id}&origem=CSV&revisao=UNREVIEWED&perspectiva=b`;
    await page.goto(target);
    const main = page.locator('main').filter({ visible: true });
    const table = main.getByRole('table', { name: 'Lançamentos por data de caixa' });
    await expect(table.getByRole('checkbox')).toHaveCount(50);
    await expect(table.locator('tbody tr')).toHaveCount(50);
    await expect(
      main.getByRole('checkbox', { name: 'Selecionar esta página (50 registros)', exact: true }),
    ).toBeVisible();
    await expect(main).toContainText('Página 1 de 2 · 52 registros');
    await main.getByRole('link', { name: 'Próxima página', exact: true }).click();
    await expect(table.getByRole('checkbox')).toHaveCount(2);
    await expect(table.locator('tbody tr')).toHaveCount(2);
    await expect(
      main.getByRole('checkbox', { name: 'Selecionar esta página (2 registros)', exact: true }),
    ).toBeVisible();
    await main
      .getByRole('link', { name: /^Ver movimento/ })
      .first()
      .click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe do movimento', exact: true }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Voltar aos lançamentos', exact: true }).click();
    await expect(page).toHaveURL(/pagina=2/);
    await main.getByText(/^Mais filtros/).click();
    await expect(main.getByRole('combobox', { name: 'Origem', exact: true })).toHaveValue('CSV');
    await expect(main.getByRole('combobox', { name: 'Revisão', exact: true })).toHaveValue(
      'UNREVIEWED',
    );
    await main.getByRole('link', { name: 'Página anterior', exact: true }).click();
    const selected = records.data!.slice(0, 2);
    for (const row of selected)
      await main
        .getByRole('checkbox', { name: `Selecionar ${row.description}`, exact: true })
        .check();
    await main.getByLabel('Tipo econômico da classificação').selectOption('EXPENSE');
    await main.getByLabel('Categoria da classificação').selectOption(category.data.id);
    await main.getByLabel('Responsabilidade para os selecionados').selectOption('HALF');
    await main
      .getByLabel('Motivo da classificação')
      .fill('Consumos sintéticos divididos pela metade');
    await page.setViewportSize({ width: 360, height: 800 });
    await main.getByRole('button', { name: 'Revisar classificação', exact: true }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(
      dialog.getByRole('heading', {
        name: 'Confirmar classificação dos selecionados',
        exact: true,
      }),
    ).toBeFocused();
    await expect(dialog).toContainText('2 registros selecionados');
    await expect(dialog).toContainText(`Categoria após: Consumo revisado ${suffix}`);
    for (const row of selected)
      await expect(
        dialog.getByRole('heading', { name: row.description, exact: true }),
      ).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(
      main.getByRole('button', { name: 'Revisar classificação', exact: true }),
    ).toBeFocused();
    await expect(main.getByLabel('Motivo da classificação')).toHaveValue(
      'Consumos sintéticos divididos pela metade',
    );
    await main.getByRole('button', { name: 'Revisar classificação', exact: true }).click();
    await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect
      .poll(async () => {
        const result = await client
          .from('review_transactions_read')
          .select('id', { count: 'exact', head: true })
          .eq('account_id', account.data.id)
          .eq('review_state', 'CONFIRMED');
        expect(result.error).toBeNull();
        return result.count;
      })
      .toBe(2);
    expect(
      (
        await client
          .from('payments_read')
          .select('id', { count: 'exact', head: true })
          .in(
            'transaction_id',
            selected.map((row) => row.id),
          )
      ).count,
    ).toBe(0);
    const longRow = records.data!.find((row) => row.description === longDescription)!;
    await page.goto(
      `/app/lancamentos/${longRow.id}?periodo=2046-11&origem=CSV&conta=${account.data.id}`,
    );
    await expect(page.getByRole('heading', { name: longDescription, exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.goto(
      `/app/lancamentos/${selected[0].id}?periodo=2046-11&origem=CSV&conta=${account.data.id}`,
    );
    await expect(page.getByTestId('purchase-summary')).toContainText('50,00');
    await expect(page.locator('main').filter({ visible: true })).toContainText(
      'Classificação confirmada',
    );
    await main.getByText('Histórico deste lançamento', { exact: true }).click();
    await expect(main.getByText('Lançamento classificado').first()).toBeVisible();
    await expect(page.locator('main').filter({ visible: true })).toContainText(
      'Lançamento classificado',
    );
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await page.reload();
    await expect(page.locator('main').filter({ visible: true })).not.toContainText('100,00');
    expect(errors).toEqual([]);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-01 / CT-44: edição concorrente recarrega a base mantendo rascunho e exige nova prévia', async ({
  page,
  context,
  browser,
}) => {
  const client = await privateSession(context);
  const otherContext = await browser.newContext();
  try {
    const other = await privateSession(otherContext, 'A');
    const members = (
      await client.from('household_members').select('id,member_order').order('member_order')
    ).data!;
    const suffix = crypto.randomUUID().slice(0, 8);
    const account = parseResult(
      (
        await client.rpc('create_manual_account', {
          p_payload: {
            name: `Concorrência sintética ${suffix}`,
            type: 'BANK',
            ownership: 'INDIVIDUAL',
            ownerId: members[0].id,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Conta sintética para concorrência',
        })
      ).data,
      createdSchema,
    );
    if (!account.ok) throw new Error('Conta de concorrência indisponível.');
    const movement = parseResult(
      (
        await client.rpc('record_manual_entry', {
          p_payload: {
            accountId: account.data.id,
            date: '2047-11-15',
            direction: 'IN',
            cents: '12345',
            description: `Receita sintética ${suffix}`,
            economicType: 'INCOME',
            categoryId: null,
            payerId: null,
            operatorId: null,
            obligationId: null,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Movimento sintético para concorrência',
        })
      ).data,
      createdSchema,
    );
    if (!movement.ok) throw new Error('Movimento de concorrência indisponível.');
    await page.goto(`/app/lancamentos/${movement.data.id}?periodo=2047-11&origem=MANUAL`);
    await page.getByLabel('Responsável operacional da classificação').selectOption(members[0].id);
    await page.getByLabel('Motivo da classificação').fill('Rascunho sintético que deve permanecer');
    await page.getByRole('button', { name: 'Revisar classificação', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    const current = (
      await other
        .from('review_transactions_read')
        .select('version')
        .eq('id', movement.data.id)
        .single()
    ).data!;
    const payload = {
      records: [
        {
          id: movement.data.id,
          version: current.version,
          purchase: null,
          obligationId: null,
          obligationVersion: null,
        },
      ],
      economicType: 'INCOME',
      categoryId: null,
      operatorId: members[1].id,
    };
    const preview = parseResult(
      (await other.rpc('preview_transaction_classification', { p_payload: payload })).data,
      reviewPreviewSchema,
    );
    if (!preview.ok) throw new Error('Prévia concorrente indisponível.');
    expect(
      (
        await other.rpc('classify_transactions', {
          p_payload: payload,
          p_preview: preview.data,
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Edição concorrente do outro integrante',
        })
      ).data,
    ).toMatchObject({ ok: true });
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Recarregar dados mantendo edição', exact: true })
      .click();
    await expect(page.getByRole('region', { name: 'Dados atuais após recarregar' })).toContainText(
      `versão atual ${current.version + 1}`,
    );
    await expect(page.getByLabel('Motivo da classificação')).toHaveValue(
      'Rascunho sintético que deve permanecer',
    );
    await expect(page.getByLabel('Responsável operacional da classificação')).toHaveValue(
      members[0].id,
    );
    await page.getByRole('button', { name: 'Revisar classificação', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText(
      'Responsável operacional anterior: Integrante B',
    );
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect
      .poll(
        async () =>
          (
            await client
              .from('review_transactions_read')
              .select('version')
              .eq('id', movement.data.id)
              .single()
          ).data?.version,
      )
      .toBe(current.version + 2);
    const result = (
      await client
        .from('review_transactions_read')
        .select('operational_member_id,review_state')
        .eq('id', movement.data.id)
        .single()
    ).data!;
    expect(result).toMatchObject({
      operational_member_id: members[0].id,
      review_state: 'CONFIRMED',
    });
  } finally {
    await otherContext.close();
    await clearFixtureMfa('A');
    await clearFixtureMfa();
  }
});
