import { test, expect, type BrowserContext } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { z } from 'zod';
import { formatBRL } from '../../src/domain/money/format';
import { monthlySettlementSchema } from '../../src/domain/monthly-settlement';
import { parseResult } from '../../src/server/commands/result';
import { privateSession, clearFixtureMfa } from './local-auth';

async function paymentFixture(context: BrowserContext, type: 'CASH' | 'BANK') {
  const client = await privateSession(context);
  const members = z
    .array(z.object({ id: z.uuid(), profiles: z.object({ display_name: z.string() }) }))
    .length(2)
    .parse(
      (
        await client
          .from('household_members')
          .select('id,profiles!household_members_user_id_fkey(display_name)')
          .order('member_order')
      ).data,
    );
  const suffix = crypto.randomUUID().slice(0, 8);
  const account = await client.rpc('create_manual_account', {
    p_payload: { name: `Pagamento UI ${suffix}`, type, ownership: 'JOINT', ownerId: null },
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Conta sintética de pagamento',
  });
  expect(account.data).toMatchObject({ ok: true });
  const purchase = {
    description: `Despesa UI ${suffix}`,
    period: '2044-03-01',
    dueDate: '2044-03-15',
    total: '80000',
    components: [
      {
        description: 'Consumo sintético',
        kind: 'BASE',
        cents: '80000',
        policy: { mode: 'CUSTOM_AMOUNT', amounts: ['56000', '24000'] },
      },
    ],
  };
  const preview = await client.rpc('preview_commitment', { p_payload: purchase });
  expect(preview.data).toMatchObject({ ok: true });
  const approved = await client.rpc('create_commitment', {
    p_payload: purchase,
    p_preview: (preview.data as { data: never }).data,
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Compra sintética de pagamento',
  });
  expect(approved.data).toMatchObject({ ok: true });
  const movement = await client.rpc('record_manual_entry', {
    p_payload: {
      accountId: (account.data as { data: { id: string } }).data.id,
      date: '2044-03-15',
      direction: 'OUT',
      cents: '80000',
      description: `Movimento UI ${suffix}`,
      economicType: 'EXPENSE',
      payerId: members[0].id,
      operatorId: members[1].id,
      categoryId: null,
      obligationId: (approved.data as { data: { id: string } }).data.id,
    },
    p_version: 0,
    p_key: crypto.randomUUID(),
    p_reason: 'Movimento sintético de pagamento',
  });
  expect(movement.data).toMatchObject({ ok: true });
  const baseline = (
    await client
      .from('settlement_balances_read')
      .select('confirmed,provisional')
      .eq('member_id', members[0].id)
      .single()
  ).data!;
  return {
    client,
    members,
    transactionId: (movement.data as { data: { id: string } }).data.id,
    baseline,
  };
}

test('US-03-04/05: confirmar espécie na interface, revisar centavos, cancelar e reverter sem apagar o caixa', async ({
  page,
  context,
}) => {
  const { client, members, transactionId, baseline } = await paymentFixture(context, 'CASH');
  await page.goto(`/app/lancamentos/${transactionId}?periodo=2044-03&perspectiva=b`);
  const a = page.getByLabel(`Contribuição de ${members[0].profiles.display_name}`, { exact: true });
  await a.fill('799,99');
  await page.getByLabel('Motivo do pagamento').fill('Confirmar espécie sintética');
  await page.getByRole('button', { name: 'Revisar pagamento' }).click();
  await expect(
    page.getByRole('alert').filter({ hasText: 'contribuições precisam somar' }),
  ).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await a.fill('800,00');
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('button', { name: 'Revisar pagamento' }).click();
  await expect(
    page.getByRole('dialog').getByRole('heading', { name: 'Confirmar pagamento em espécie' }),
  ).toBeFocused();
  const close = await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Fechar' })
    .boundingBox();
  const titleRects = await page
    .getByRole('dialog')
    .getByRole('heading', { name: 'Confirmar pagamento em espécie' })
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return Array.from(range.getClientRects(), (rect) => ({
        x: rect.x,
        y: rect.y,
        right: rect.right,
        bottom: rect.bottom,
      }));
    });
  expect(close).not.toBeNull();
  expect(
    titleRects.every(
      (rect) =>
        rect.right <= close!.x ||
        rect.x >= close!.x + close!.width ||
        rect.bottom <= close!.y ||
        rect.y >= close!.y + close!.height,
    ),
  ).toBe(true);
  await expect(page.getByRole('dialog')).toContainText(/R\$\s240,00/);
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(a).toHaveValue('800,00');
  await expect(page.getByRole('button', { name: 'Revisar pagamento' })).toBeFocused();
  await page.getByRole('button', { name: 'Revisar pagamento' }).click();
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhe do pagamento' })).toBeVisible();
  await expect(page).toHaveURL(/perspectiva=b/);
  const summary = page.getByTestId('payment-summary').filter({ visible: true });
  await expect(summary).toContainText('Confirmado');
  await expect(summary).toContainText(/R\$\s240,00/);
  const balance = (
    await client
      .from('settlement_balances_read')
      .select('confirmed')
      .eq('member_id', members[0].id)
      .single()
  ).data!;
  expect(BigInt(balance.confirmed) - BigInt(baseline.confirmed)).toBe(24000n);
  await page.getByRole('button', { name: 'Ocultar valores' }).click();
  await expect(summary).not.toContainText('240,00');
  await page.getByRole('button', { name: 'Mostrar valores' }).click();
  await page.getByLabel('Motivo da reversão').fill('Reverter conciliação sintética');
  await page.getByRole('button', { name: 'Revisar reversão' }).click();
  await expect(page.getByRole('dialog')).toContainText(/-R\$\s240,00/);
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhe do movimento' })).toBeVisible();
  await expect(page.getByText('Pagamento revertido', { exact: true })).toBeVisible();
  expect(
    (await client.from('transactions_read').select('status').eq('id', transactionId).single()).data
      ?.status,
  ).toBe('POSTED');
  expect(
    (
      await client
        .from('settlement_balances_read')
        .select('confirmed')
        .eq('member_id', members[0].id)
        .single()
    ).data?.confirmed,
  ).toBe(baseline.confirmed);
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

test('US-03-05: banco permanece provisório e detalhe/histórico/painel distinguem seus efeitos', async ({
  page,
  context,
}) => {
  const { client, members, transactionId, baseline } = await paymentFixture(context, 'BANK');
  const monthBefore = parseResult(
    (await client.rpc('read_monthly_settlement', { p_period: '2044-03-01' })).data,
    monthlySettlementSchema,
  );
  if (!monthBefore.ok) throw new Error('Saldo sintético da competência indisponível.');
  await page.goto(`/app/lancamentos/${transactionId}?periodo=2044-03&ocultar=1`);
  await page.getByRole('button', { name: 'Mostrar valores' }).click();
  await expect(
    page
      .getByText('Banco informado permanece provisório até evidência bancária.')
      .filter({ visible: true }),
  ).toBeVisible();
  await page.getByLabel('Motivo do pagamento').fill('Relatar pagamento bancário sintético');
  await page.getByRole('button', { name: 'Revisar pagamento' }).click();
  await expect(page.getByRole('dialog')).toContainText('Provisório');
  await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Detalhe do pagamento' })).toBeVisible();
  await expect(page.getByTestId('payment-summary').filter({ visible: true })).toContainText(
    'Provisório',
  );
  await expect(page).not.toHaveURL(/ocultar=1/);
  await page.goto(`${page.url()}&pagina=2`);
  await expect(page.getByRole('link', { name: 'Ver acerto do casal' })).toHaveAttribute(
    'href',
    '/app/acerto?periodo=2044-03&pagina=2',
  );
  const balance = (
    await client
      .from('settlement_balances_read')
      .select('confirmed,provisional')
      .eq('member_id', members[0].id)
      .single()
  ).data!;
  expect(balance.confirmed).toBe(baseline.confirmed);
  expect(BigInt(balance.provisional) - BigInt(baseline.provisional)).toBe(24000n);
  await page.getByRole('link', { name: 'Ver acerto do casal' }).click();
  const memberBalance = page.getByTestId(`balance-${members[0].id}`);
  await expect(
    memberBalance
      .locator('dl > div')
      .filter({ has: page.getByText('Crédito confirmado', { exact: true }) })
      .locator('dd'),
  ).toHaveText(formatBRL(monthBefore.data.confirmed.endingCredit[0]));
  await expect(
    memberBalance
      .locator('dl > div')
      .filter({ has: page.getByText('Crédito provisório', { exact: true }) })
      .locator('dd'),
  ).toHaveText(formatBRL(BigInt(monthBefore.data.provisional.credits[0]) + 24000n));
  await page.goto('/app/configuracoes?tipo=payment.record&periodo=2044-03');
  await expect(page.getByLabel('Tipo de alteração')).toHaveValue('payment.record');
  await page.getByRole('table').getByRole('link', { name: 'Ver alteração' }).first().click();
  await expect(page.getByTestId('payment-summary').filter({ visible: true })).toContainText(
    'Provisório',
  );
  await clearFixtureMfa();
});

test('US-03-05 / CT-37/54: dois integrantes confirmam sob lock sem repetir origem nem exceder obrigação', async ({
  context,
  browser,
}) => {
  const otherContext = await browser.newContext();
  try {
    const clientB = await privateSession(context);
    const clientA = await privateSession(otherContext, 'A');
    expect((await clientA.auth.getUser()).data.user?.id).toBe(
      'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    );
    const clients = [clientA, clientB];
    const members = (
      await clientB.from('household_members').select('id,user_id').order('member_order')
    ).data!;
    const suffix = crypto.randomUUID().slice(0, 8);
    const account = await clientB.rpc('create_manual_account', {
      p_payload: {
        name: `Caixa concorrente ${suffix}`,
        type: 'CASH',
        ownership: 'JOINT',
        ownerId: null,
      },
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Caixa sintético para concorrência',
    });
    expect(account.data).toMatchObject({ ok: true });
    const accountId = (account.data as { data: { id: string } }).data.id;
    async function purchase() {
      const payload = {
        description: `Consumo concorrente ${crypto.randomUUID().slice(0, 8)}`,
        period: '2043-03-01',
        dueDate: '2043-03-15',
        total: '100',
        components: [
          { description: 'Consumo dividido', kind: 'BASE', cents: '100', policy: { mode: 'HALF' } },
        ],
      };
      const preview = await clientB.rpc('preview_commitment', { p_payload: payload });
      expect(preview.data).toMatchObject({ ok: true });
      const result = await clientB.rpc('create_commitment', {
        p_payload: payload,
        p_preview: (preview.data as { data: never }).data,
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Consumo sintético concorrente',
      });
      expect(result.data).toMatchObject({ ok: true });
      return (result.data as { data: { id: string } }).data.id;
    }
    async function movement(obligationId: string) {
      const response = await clientB.rpc('record_manual_entry', {
        p_payload: {
          accountId,
          date: '2043-03-15',
          direction: 'OUT',
          cents: '100',
          description: 'Saída concorrente sintética',
          economicType: 'EXPENSE',
          payerId: members[0].id,
          operatorId: null,
          categoryId: null,
          obligationId,
        },
        p_version: 0,
        p_key: crypto.randomUUID(),
        p_reason: 'Movimento sintético concorrente',
      });
      expect(response.data).toMatchObject({ ok: true });
      return (response.data as { data: { id: string } }).data.id;
    }
    const obligation = await purchase();
    const sources = [await movement(obligation), await movement(obligation)];
    const payloads = sources.map((transactionId) => ({
      transactionId,
      date: '2043-03-15',
      confirmed: true,
      contributions: ['100', '0'],
    }));
    const previews = await Promise.all(
      clients.map((client, index) => client.rpc('preview_payment', { p_payload: payloads[index] })),
    );
    for (const preview of previews) expect(preview.data).toMatchObject({ ok: true });
    const results = await Promise.all(
      clients.map((client, index) =>
        client.rpc('record_payment', {
          p_payload: payloads[index],
          p_preview: (previews[index].data as { data: never }).data,
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Confirmar concorrência em espécie',
        }),
      ),
    );
    expect(results.filter((r) => (r.data as { ok: boolean }).ok)).toHaveLength(1);
    expect(results.find((r) => !(r.data as { ok: boolean }).ok)?.data).toMatchObject({
      ok: false,
      code: 'ALLOCATION_EXCEEDS_BALANCE',
    });
    const allocations = await clientB
      .from('payment_allocations_read')
      .select('cents')
      .eq('obligation_id', obligation);
    expect(allocations.data?.map((row) => row.cents)).toEqual(['100']);

    const second = await purchase();
    const source = await movement(second);
    const payload = {
      transactionId: source,
      date: '2043-03-15',
      confirmed: true,
      contributions: ['100', '0'],
    };
    const preview = await clientB.rpc('preview_payment', { p_payload: payload });
    expect(preview.data).toMatchObject({ ok: true });
    const requests = clients.map(() => ({
      p_payload: payload,
      p_preview: (preview.data as { data: never }).data,
      p_version: 0,
      p_key: crypto.randomUUID(),
      p_reason: 'Mesma origem confirmada concorrentemente',
    }));
    const same = await Promise.all(
      clients.map((client, index) => client.rpc('record_payment', requests[index])),
    );
    expect(same.filter((r) => (r.data as { ok: boolean }).ok)).toHaveLength(1);
    expect(same.find((r) => !(r.data as { ok: boolean }).ok)?.data).toMatchObject({
      ok: false,
      code: 'VERSION_CONFLICT',
    });
    const winner = same.findIndex((r) => (r.data as { ok: boolean }).ok);
    expect((await clients[winner].rpc('record_payment', requests[winner])).data).toEqual(
      same[winner].data,
    );
    const paymentId = (same[winner].data as { data: { id: string } }).data.id;
    const rows = await clientB
      .from('payments_read')
      .select('id,confirmed_by', { count: 'exact' })
      .eq('transaction_id', source);
    expect(rows.count).toBe(1);
    expect(rows.data?.[0].confirmed_by).toBe(members[winner].id);
    const postings = await clientB
      .from('settlement_postings_read')
      .select('cents')
      .eq('payment_id', paymentId);
    expect(postings.data).toHaveLength(2);
    expect(postings.data!.reduce((sum, row) => sum + BigInt(row.cents), 0n)).toBe(0n);
    const reversed = await clients[1 - winner].rpc('reverse_payment', {
      p_id: paymentId,
      p_date: '2043-03-16',
      p_version: 1,
      p_key: crypto.randomUUID(),
      p_reason: 'Outro integrante reverte o snapshot aprovado',
    });
    expect(reversed.data).toMatchObject({ ok: true, version: 2 });
    expect(
      (await clientB.from('transactions_read').select('status').eq('id', source).single()).data
        ?.status,
    ).toBe('POSTED');
  } finally {
    await otherContext.close();
    await clearFixtureMfa('A');
    await clearFixtureMfa();
  }
});
