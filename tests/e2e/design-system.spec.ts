import { expect, test } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';
import { z } from 'zod';
import { parseResult } from '../../src/server/commands/result';

test('US-05-05: cabeçalho compacto e cinco destinos mobile deixam espaço para o conteúdo', async ({
  page,
  context,
}) => {
  await privateSession(context);
  try {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/app/lancamentos?periodo=2050-11');
    const create = page.getByRole('link', { name: 'Novo lançamento manual', exact: true });
    await expect(create).toBeVisible();
    expect(
      await create.evaluate((node) => ({
        text: getComputedStyle(node).color,
        background: getComputedStyle(node).backgroundColor,
        height: node.getBoundingClientRect().height,
      })),
    ).toEqual({ text: 'rgb(255, 255, 255)', background: 'rgb(37, 99, 235)', height: 48 });
    const header = page.locator('.page-header');
    await expect(page.getByRole('button', { name: 'Ocultar valores', exact: true })).toBeVisible();
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(240);
    const bar = page.getByRole('navigation', { name: 'Navegação mobile', exact: true });
    await expect(bar.locator('a,button')).toHaveCount(5);
    for (const name of ['Início', 'Lançamentos', 'Compromissos', 'Conciliação', 'Mais']) {
      const destination = bar.getByRole(name === 'Mais' ? 'button' : 'link', { name, exact: true });
      await expect(destination).toBeVisible();
      expect(await destination.evaluate((node) => getComputedStyle(node).hyphens)).toBe('none');
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    for (const width of [360, 320]) {
      await page.setViewportSize({ width, height: 800 });
      const cells = await bar.locator('a,button').evaluateAll((nodes) =>
        nodes.map((node) => {
          const cell = node.getBoundingClientRect();
          const range = document.createRange();
          range.selectNodeContents(node);
          const text = range.getBoundingClientRect();
          return {
            label: node.textContent,
            fontSize: getComputedStyle(node).fontSize,
            cell: {
              left: cell.left,
              right: cell.right,
              top: cell.top,
              width: cell.width,
              height: cell.height,
            },
            text: { left: text.left, right: text.right },
          };
        }),
      );
      const rows = new Map<number, number>();
      for (const { cell, text, fontSize } of cells) {
        expect(fontSize).toBe('14px');
        expect(cell.width).toBeGreaterThanOrEqual(44);
        expect(cell.height).toBeGreaterThanOrEqual(48);
        expect(text.left).toBeGreaterThanOrEqual(cell.left);
        expect(text.right).toBeLessThanOrEqual(cell.right);
        rows.set(cell.top, (rows.get(cell.top) ?? 0) + 1);
      }
      expect([...rows.values()]).toEqual(width < 360 ? [3, 2] : [5]);
    }
    const lastControl = page
      .locator('main')
      .filter({ visible: true })
      .locator(
        'a[href],button:enabled,input:enabled:not([type="hidden"]),select:enabled,textarea:enabled,summary',
      )
      .filter({ visible: true })
      .last();
    await lastControl.focus();
    await expect(lastControl).toBeFocused();
    await expect(lastControl).toBeInViewport();
    const lastBounds = (await lastControl.boundingBox())!;
    const barBounds = (await bar.boundingBox())!;
    expect(lastBounds.y + lastBounds.height).toBeLessThanOrEqual(barBounds.y);
    await page.setViewportSize({ width: 1440, height: 900 });
    expect((await header.boundingBox())!.height).toBeLessThanOrEqual(180);
    await expect(
      page.getByRole('navigation', { name: 'Navegação principal', exact: true }),
    ).toBeVisible();
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-05: valor máximo integral, título de confirmação e privacidade cabem em 360px', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const schema = z.object({ id: z.uuid() });
  const suffix = crypto.randomUUID().slice(0, 8);
  const description = `Valor máximo integral ${suffix}`;
  try {
    const account = parseResult(
      (
        await client.rpc('create_manual_account', {
          p_payload: {
            name: `Valor máximo sintético ${suffix}`,
            type: 'CASH',
            ownership: 'JOINT',
            ownerId: null,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Conta sintética para legibilidade do valor máximo',
        })
      ).data,
      schema,
    );
    if (!account.ok) throw new Error('Conta sintética indisponível.');
    const transaction = parseResult(
      (
        await client.rpc('record_manual_entry', {
          p_payload: {
            accountId: account.data.id,
            description,
            date: '2050-11-10',
            direction: 'IN',
            cents: '999999999999999',
            economicType: 'UNCLASSIFIED',
            payerId: null,
            operatorId: null,
            categoryId: null,
            obligationId: null,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Movimento sintético para validar todos os centavos',
        })
      ).data,
      schema,
    );
    if (!transaction.ok) throw new Error('Movimento sintético indisponível.');
    const fullValue = /R\$\s9\.999\.999\.999\.999,99/;
    for (const width of [360, 320, 1440]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 800 });
      await page.goto(`/app/lancamentos?periodo=2050-11&conta=${account.data.id}`);
      const record =
        width < 1024
          ? page
              .getByRole('list', { name: 'Lançamentos por data de caixa', exact: true })
              .getByRole('listitem')
              .filter({ hasText: description })
          : page
              .getByRole('table', { name: 'Lançamentos por data de caixa', exact: true })
              .getByRole('row')
              .filter({ hasText: description });
      await expect(record).toHaveCount(1);
      const amount = record.getByText(fullValue);
      await expect(amount).toHaveText(fullValue);
      const amountBounds = (await amount.boundingBox())!;
      if (width === 360) {
        const navigation = (await page
          .getByRole('navigation', { name: 'Navegação mobile', exact: true })
          .boundingBox())!;
        expect(amountBounds.y).toBeGreaterThanOrEqual(0);
        expect(amountBounds.y + amountBounds.height).toBeLessThanOrEqual(navigation.y);
      }
      const containingBounds = (await (
        width < 1024 ? record : amount.locator('xpath=ancestor::td[1]')
      ).boundingBox())!;
      const financialBounds = (await amount.locator('..').boundingBox())!;
      expect(financialBounds.width).toBeGreaterThan(0);
      for (const container of [containingBounds, financialBounds]) {
        expect(amountBounds.x).toBeGreaterThanOrEqual(container.x);
        expect(amountBounds.x + amountBounds.width).toBeLessThanOrEqual(
          container.x + container.width,
        );
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(`/app/lancamentos/${transaction.data.id}?periodo=2050-11`);
    const value = page.getByText(fullValue).filter({ visible: true }).first();
    await expect(value).toBeVisible();
    const bounds = (await value.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(360);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page
      .getByRole('combobox', { name: 'Tipo econômico da classificação', exact: true })
      .selectOption('INCOME');
    await page
      .getByRole('textbox', { name: 'Motivo da classificação', exact: true })
      .fill('Conferir valor máximo sintético sem confirmar alteração');
    await page.getByRole('button', { name: 'Revisar classificação', exact: true }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(fullValue);
    for (const name of ['Confirmar', 'Cancelar']) {
      const style = await dialog.getByRole('button', { name, exact: true }).evaluate((node) => ({
        fontSize: getComputedStyle(node).fontSize,
        fontWeight: getComputedStyle(node).fontWeight,
        radius: parseFloat(getComputedStyle(node).borderRadius),
        height: node.getBoundingClientRect().height,
      }));
      expect(style.fontSize).toBe('14px');
      expect(style.fontWeight).toBe('700');
      expect(style.radius).toBeGreaterThanOrEqual(style.height / 2);
      expect(style.height).toBeGreaterThanOrEqual(48);
    }
    const title = dialog.getByRole('heading', { level: 2 });
    await expect(title).toBeFocused();
    const titleBounds = (await title.boundingBox())!;
    const closeBounds = (await dialog
      .getByRole('button', { name: 'Fechar', exact: true })
      .boundingBox())!;
    expect(titleBounds.x + titleBounds.width).toBeLessThanOrEqual(closeBounds.x);
    expect(await dialog.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('button', { name: 'Revisar classificação', exact: true }),
    ).toBeFocused();
    await expect(
      page.getByRole('textbox', { name: 'Motivo da classificação', exact: true }),
    ).toHaveValue('Conferir valor máximo sintético sem confirmar alteração');
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await page.reload();
    await expect(page.locator('main').filter({ visible: true })).not.toContainText(fullValue);
  } finally {
    await clearFixtureMfa();
  }
});

test('US-05-05: rótulos essenciais da fila permanecem inteiros com descrição longa e valores completos', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  const suffix = crypto.randomUUID().slice(0, 8);
  const description = `Descrição sintética longa ${'x'.repeat(460)} ${suffix}`;
  const normalDescription = `Compra sintética regular ${suffix}`;
  const accountName = `Conta sintética para legibilidade ${suffix}`;
  try {
    const account = parseResult(
      (
        await client.rpc('create_manual_account', {
          p_payload: {
            name: accountName,
            type: 'BANK',
            ownership: 'JOINT',
            ownerId: null,
          },
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Preparar conta sintética para regressão de legibilidade',
        })
      ).data,
      z.object({ id: z.uuid() }),
    );
    if (!account.ok) throw new Error('Conta sintética indisponível.');
    await page.goto('/app/importacoes/nova');
    const form = page
      .getByRole('form', { name: 'Preparar importação de extrato' })
      .filter({ visible: true });
    await form.getByLabel('Conta do extrato').selectOption(account.data.id);
    await form.getByLabel('Formato do arquivo').selectOption('CSV');
    await form.getByLabel('Arquivo sintético').setInputFiles({
      name: 'legibilidade-sintetica.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `Data;Descrição;Valor\n10/11/2050;${description};-9.999.999.999.999,99\n10/11/2050;${normalDescription};-123,45\n`,
      ),
    });
    await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
    await page
      .getByLabel('Motivo da importação')
      .filter({ visible: true })
      .fill('Preparar dois movimentos exclusivamente sintéticos');
    await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
    ).toBeVisible();
    const before = await client
      .from('transactions_read')
      .select('id,description,cents,version')
      .eq('account_id', account.data.id)
      .order('id');
    expect(before.error).toBeNull();
    expect(before.data).toHaveLength(2);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app/importacoes');
    const imported = page
      .getByRole('table', { name: 'Extratos importados de arquivos', exact: true })
      .getByRole('row')
      .filter({ hasText: accountName });
    await expect(imported).toHaveCount(1);
    const smallSizes = await imported
      .locator('small')
      .evaluateAll((nodes) => nodes.map((node) => parseFloat(getComputedStyle(node).fontSize)));
    expect(smallSizes.length).toBeGreaterThan(0);
    for (const size of smallSizes)
      expect
        .soft(size, 'Texto auxiliar da importação deve ter ao menos 14px')
        .toBeGreaterThanOrEqual(14);
    const connections = await client
      .from('bank_connections_read')
      .select('id')
      .eq('mode', 'mock')
      .limit(1);
    expect(connections.error).toBeNull();
    await page.goto('/app/configuracoes/conexoes');
    if (!connections.data?.length) {
      await page
        .locator('summary')
        .filter({ hasText: /^Nova conexão$/ })
        .click();
      await page
        .getByLabel('Identificador da conexão')
        .fill('22222222-2222-4222-8222-222222222222');
      await page
        .getByLabel('Motivo da configuração')
        .fill('Preparar demonstração exclusivamente sintética de legibilidade');
      await page.getByRole('button', { name: 'Vincular conexão sintética', exact: true }).click();
    }
    const demo = page
      .getByRole('table', { name: 'Conexões cadastradas', exact: true })
      .getByRole('cell', { name: 'Demonstração local', exact: true })
      .first();
    await expect(demo).toBeVisible();
    const demoLines = await demo.evaluate((node) => {
      const range = document.createRange();
      range.setStart(node.firstChild!, 0);
      range.setEnd(node.firstChild!, 'Demonstração'.length);
      return range.getClientRects().length;
    });
    expect.soft(demoLines, 'Demonstração não pode ser fragmentada').toBe(1);
    for (const width of [1440, 1280, 1024, 360]) {
      await page.setViewportSize({ width, height: width === 360 ? 800 : 900 });
      await page.goto(`/app/lancamentos?periodo=2050-11&conta=${account.data.id}`);
      const records = page.getByRole(width < 1024 ? 'list' : 'table', {
        name: 'Lançamentos por data de caixa',
        exact: true,
      });
      await expect(records).toBeVisible();
      if (width >= 1024) {
        const header = records.getByRole('columnheader', { name: 'Classificação', exact: true });
        const lines = await header.evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length;
        });
        expect(lines, `Classificação não pode ser fragmentada em ${width}px`).toBe(1);
      }
      for (const [text, value] of [
        [description, /R\$\s9\.999\.999\.999\.999,99/],
        [normalDescription, /R\$\s123,45/],
      ] as const) {
        const record = records
          .getByRole(width < 1024 ? 'listitem' : 'row')
          .filter({ hasText: text });
        await expect(record).toHaveCount(1);
        await expect(record).toContainText(text);
        const fragments = await record.evaluate((node) => {
          return ['10/11/2050', 'Banco:', 'Processado', 'Revisão:', 'classificado'].map((token) => {
            const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
            let textNode = walker.nextNode();
            while (textNode) {
              const index = textNode.textContent?.indexOf(token) ?? -1;
              if (index >= 0) {
                const range = document.createRange();
                range.setStart(textNode, index);
                range.setEnd(textNode, index + token.length);
                return { token, lines: range.getClientRects().length };
              }
              textNode = walker.nextNode();
            }
            return { token, lines: 0 };
          });
        });
        for (const { token, lines } of fragments)
          expect(lines, `${token} fragmentado em ${width}px`).toBe(1);
        const amount = record.getByText(value);
        await expect(amount).toHaveText(value);
        const bounds = (await amount.boundingBox())!;
        for (const container of [record, amount.locator('..')]) {
          const outer = (await container.boundingBox())!;
          expect(bounds.x).toBeGreaterThanOrEqual(outer.x);
          expect(bounds.x + bounds.width).toBeLessThanOrEqual(outer.x + outer.width);
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
        true,
      );
    }
    const after = await client
      .from('transactions_read')
      .select('id,description,cents,version')
      .eq('account_id', account.data.id)
      .order('id');
    expect(after.error).toBeNull();
    expect(after.data).toEqual(before.data);
  } finally {
    await clearFixtureMfa();
  }
});
