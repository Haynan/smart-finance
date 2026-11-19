import { test, expect, type Page } from '@playwright/test';
import { privateSession, clearFixtureMfa } from './local-auth';
import { formatBRL } from '../../src/domain/money/format';
import { monthlySettlementSchema } from '../../src/domain/monthly-settlement';
import { parseResult } from '../../src/server/commands/result';

async function revealOpeningBalance(page: Page, heading: string) {
  const title = page.getByRole('heading', { name: heading, exact: true, includeHidden: true });
  await expect(title).toBeAttached();
  const summary = page.locator('summary').filter({ hasText: /^Saldo inicial e decisões/ });
  await expect(summary).toBeVisible();
  const panel = summary.locator('..');
  if ((await panel.getAttribute('open')) === null) await summary.click();
  await expect(panel).toHaveAttribute('open', '');
  await expect(title).toBeVisible();
}

test('US-03-05: proposta concorrente e aceite bilateral não duplicam saldo inicial', async ({
  context,
  browser,
}) => {
  const other = await browser.newContext();
  let openingId: string | undefined;
  const clientB = await privateSession(context);
  const clientA = await privateSession(other, 'A');
  try {
    const clients = [clientA, clientB];
    const members = (await clientA.from('household_members').select('id').order('member_order'))
      .data!;
    const baseline = (await clientA.from('settlement_balances_read').select('member_id,confirmed'))
      .data!;
    const input = { date: '2045-04-01', credits: ['43000', '-43000'] };
    const results = await Promise.all(
      clients.map((client) =>
        client.rpc('propose_opening_balance', {
          p_payload: input,
          p_version: 0,
          p_key: crypto.randomUUID(),
          p_reason: 'Proposta sintética concorrente',
        }),
      ),
    );
    const winner = results.findIndex((r) => (r.data as { ok: boolean })?.ok);
    openingId = (results[winner]?.data as { data: { id: string } })?.data.id;
    expect(results.filter((r) => (r.data as { ok: boolean })?.ok)).toHaveLength(1);
    expect(results[1 - winner].data).toMatchObject({ code: 'VERSION_CONFLICT' });
    expect(
      (await clients[winner].from('settlement_balances_read').select('member_id,confirmed')).data,
    ).toEqual(baseline);
    expect(
      (
        await clients[winner].rpc('accept_opening_balance', {
          p_id: openingId!,
          p_version: 1,
          p_key: crypto.randomUUID(),
          p_reason: 'Tentativa de autoaceite',
        })
      ).data,
    ).toMatchObject({ code: 'FORBIDDEN' });
    const accept = {
      p_id: openingId!,
      p_version: 1,
      p_key: crypto.randomUUID(),
      p_reason: 'Aceite sintético bilateral',
    };
    const accepted = await Promise.all([
      clients[1 - winner].rpc('accept_opening_balance', accept),
      clients[1 - winner].rpc('accept_opening_balance', accept),
    ]);
    expect(accepted[0].data).toMatchObject({ ok: true, version: 2 });
    expect(accepted[1].data).toEqual(accepted[0].data);
    const balances = (await clientA.from('settlement_balances_read').select('member_id,confirmed'))
      .data!;
    for (const [index, person] of members.entries())
      expect(
        BigInt(balances.find((b) => b.member_id === person.id)!.confirmed) -
          BigInt(baseline.find((b) => b.member_id === person.id)!.confirmed),
      ).toBe(index === 0 ? 43000n : -43000n);
    const reversal = {
      p_id: openingId!,
      p_date: '2045-04-02',
      p_version: 2,
      p_key: crypto.randomUUID(),
      p_reason: 'Reverter acordo sintético concorrente',
    };
    const reversed = await Promise.all([
      clients[winner].rpc('reverse_opening_balance', reversal),
      clients[winner].rpc('reverse_opening_balance', reversal),
    ]);
    expect(reversed[0].data).toMatchObject({ ok: true, version: 3 });
    expect(reversed[1].data).toEqual(reversed[0].data);
    expect(
      (await clientA.from('settlement_balances_read').select('member_id,confirmed')).data,
    ).toEqual(baseline);
    const postings = (
      await clientA
        .from('settlement_postings_read')
        .select('cents,reverses')
        .eq('opening_id', openingId!)
    ).data!;
    expect(postings).toHaveLength(4);
    expect(postings.reduce((total, p) => total + BigInt(p.cents), 0n)).toBe(0n);
    expect(postings.filter((p) => p.reverses)).toHaveLength(2);
    const events = (await clientA.from('audit_events').select('action').eq('entity_id', openingId!))
      .data!;
    expect(events.map((e) => e.action).sort()).toEqual([
      'opening.accept',
      'opening.propose',
      'opening.reverse',
    ]);
  } finally {
    if (openingId) {
      const entry = await clientA
        .from('opening_balances_read')
        .select('status,version')
        .eq('id', openingId)
        .single();
      if (entry.data && entry.data.status !== 'REVERSED')
        await clientA.rpc('reverse_opening_balance', {
          p_id: openingId,
          p_date: '2045-04-02',
          p_version: entry.data.version,
          p_key: crypto.randomUUID(),
          p_reason: 'Encerrar fixture sintética de saldo inicial',
        });
    }
    await other.close();
    await clearFixtureMfa('A');
    await clearFixtureMfa();
  }
});

test('US-03-05: interface propõe, outro integrante aceita e reversão preserva saldo e histórico', async ({
  page,
  context,
  browser,
}) => {
  const other = await browser.newContext();
  const clientB = await privateSession(context);
  await privateSession(other, 'A');
  let openingId: string | undefined;
  try {
    const memberA = (
      await clientB
        .from('household_members')
        .select('id')
        .eq('user_id', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
        .single()
    ).data!.id;
    const before = (
      await clientB
        .from('settlement_balances_read')
        .select('confirmed')
        .eq('member_id', memberA)
        .single()
    ).data!.confirmed;
    const monthBefore = parseResult(
      (await clientB.rpc('read_monthly_settlement', { p_period: '2045-04-01' })).data,
      monthlySettlementSchema,
    );
    if (!monthBefore.ok) throw new Error('Saldo sintético da competência indisponível.');
    const memberIndex = monthBefore.data.members[0] === memberA ? 0 : 1;
    await page.goto('/app/acerto?periodo=2045-04&perspectiva=b');
    await revealOpeningBalance(page, 'Saldo inicial não definido');
    await page.getByLabel('Valor do saldo inicial').fill('0,00');
    await page.getByLabel('Quem tem a receber').selectOption('none');
    await page.getByLabel('Data do saldo inicial').fill('01/04/2045');
    await page.getByLabel('Motivo do saldo inicial').fill('Conferir acordo sem saldo sintético');
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Revisar saldo inicial' }).click();
    await expect(page.getByRole('dialog')).toContainText('R$');
    await expect(page.getByRole('dialog')).toContainText('0,00');
    await page.setViewportSize({ width: 360, height: 800 });
    const headerFits = await page.getByRole('dialog').evaluate((element) => {
      const close = element
        .querySelector(':scope > [data-slot="dialog-close"]')!
        .getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element.querySelector('[data-slot="dialog-description"]')!);
      return Array.from(range.getClientRects()).every(
        (rect) =>
          rect.right <= close.left ||
          rect.left >= close.right ||
          rect.bottom <= close.top ||
          rect.top >= close.bottom,
      );
    });
    expect.soft(headerFits).toBe(true);
    await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(page.getByLabel('Valor do saldo inicial')).toHaveValue('0,00');
    await expect(page.getByRole('button', { name: 'Revisar saldo inicial' })).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByLabel('Valor do saldo inicial').fill('430,00');
    await page.getByLabel('Quem tem a receber').selectOption('a');
    await page.getByRole('button', { name: 'Revisar saldo inicial' }).click();
    await expect(page.getByRole('dialog')).toContainText(/R\$\s430,00/);
    await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Saldo inicial aguardando aceite', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: 'Revisar aceite do saldo inicial' })).toHaveCount(
      0,
    );
    const active = await clientB
      .from('opening_balances_read')
      .select('id')
      .eq('status', 'PENDING')
      .single();
    openingId = active.data!.id;
    expect(
      (
        await clientB
          .from('settlement_balances_read')
          .select('confirmed')
          .eq('member_id', memberA)
          .single()
      ).data?.confirmed,
    ).toBe(before);
    const pageA = await other.newPage();
    await pageA.goto('http://127.0.0.1:3000/app/acerto?periodo=2045-04&perspectiva=b');
    await revealOpeningBalance(pageA, 'Saldo inicial aguardando aceite');
    await pageA.getByLabel('Motivo do aceite').fill('Aceitar saldo sintético proposto por B');
    await pageA.getByRole('button', { name: 'Revisar aceite do saldo inicial' }).click();
    await expect(pageA.getByRole('dialog')).toContainText('Saldo inicial confirmado');
    await pageA.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(
      pageA.getByRole('heading', { name: 'Saldo inicial confirmado', exact: true }),
    ).toBeVisible();
    await expect(
      pageA
        .getByTestId(`balance-${memberA}`)
        .locator('dl > div')
        .filter({ has: pageA.getByText('Crédito confirmado', { exact: true }) })
        .locator('dd'),
    ).toHaveText(formatBRL(BigInt(monthBefore.data.confirmed.endingCredit[memberIndex]) + 43000n));
    await page.reload();
    await revealOpeningBalance(page, 'Saldo inicial confirmado');
    const summary = page.getByTestId('opening-summary').filter({ visible: true });
    await expect(summary).toContainText(/R\$\s430,00/);
    await page.getByRole('button', { name: 'Ocultar valores' }).click();
    await expect(summary).not.toContainText('430,00');
    await page.getByRole('button', { name: 'Mostrar valores' }).click();
    expect
      .soft(
        await page
          .getByRole('button', { name: 'Revisar reversão do saldo inicial' })
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
      )
      .toBe(true);
    await page
      .getByLabel('Motivo da reversão do saldo inicial')
      .fill('Reverter acordo sintético na interface');
    await page.getByRole('button', { name: 'Revisar reversão do saldo inicial' }).click();
    await expect(page.getByRole('dialog')).toContainText(/-R\$\s430,00/);
    await page.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Saldo inicial não definido' })).toBeVisible();
    expect(
      (
        await clientB
          .from('settlement_balances_read')
          .select('confirmed')
          .eq('member_id', memberA)
          .single()
      ).data?.confirmed,
    ).toBe(before);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/app/configuracoes?tipo=opening.reverse&periodo=2045-04');
    await page.getByRole('table').getByRole('link', { name: 'Ver alteração' }).first().click();
    await expect(page.getByTestId('opening-summary').filter({ visible: true })).toContainText(
      'Saldo inicial revertido',
    );
    await expect(page.getByTestId('opening-summary').filter({ visible: true })).toContainText(
      /R\$\s430,00/,
    );
  } finally {
    if (openingId) {
      const entry = await clientB
        .from('opening_balances_read')
        .select('status,version')
        .eq('id', openingId)
        .single();
      if (entry.data && entry.data.status !== 'REVERSED')
        await clientB.rpc('reverse_opening_balance', {
          p_id: openingId,
          p_date: '2045-04-02',
          p_version: entry.data.version,
          p_key: crypto.randomUUID(),
          p_reason: 'Encerrar fixture sintética de interface',
        });
    }
    await other.close();
    await clearFixtureMfa('A');
    await clearFixtureMfa();
  }
});
