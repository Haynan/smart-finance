import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator } from '@playwright/test';
import { z } from 'zod';
import type { CardPurchasePlanPayload } from '../../src/domain/card-purchase-plans';
import { formatPeriod } from '../../src/domain/dates/civil';
import { formatBRL } from '../../src/domain/money/format';
import { paymentPreviewSchema, reversalPreviewSchema } from '../../src/domain/money/payments';
import type { Purchase } from '../../src/domain/money/responsibility';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const exact = { exact: true };
const created = z.object({ id: z.uuid() });
const approvedJson = z.record(z.string(), z.json());
const household = z.tuple([
  z.object({ id: z.uuid(), profiles: z.object({ display_name: z.string() }) }),
  z.object({ id: z.uuid(), profiles: z.object({ display_name: z.string() }) }),
]);
const shares7030: Purchase['components'][number]['policy'] = {
  mode: 'CUSTOM_PERCENT',
  points: ['7000', '3000'],
};
const expenses = [
  { name: 'Supermercado', cents: '100000', payer: 0, policy: shares7030 },
  { name: 'Jantar', cents: '20000', payer: 1, policy: { mode: 'HALF' } },
  { name: 'Compra pessoal de B', cents: '30000', payer: 0, policy: { mode: 'PERSONAL_B' } },
  { name: 'Internet', cents: '10000', payer: 1, policy: shares7030 },
] as const;

const command = (version = 0) => ({
  p_version: version,
  p_key: crypto.randomUUID(),
  p_reason: 'Conferir o acerto mensal com dados sintéticos',
});

function approved<S extends z.ZodType>(raw: { data: unknown; error: unknown }, schema: S) {
  expect(raw.error).toBeNull();
  const result = parseResult(raw.data, schema);
  if (!result.ok) throw new Error(`${result.code} · ${result.message}`);
  return result.data;
}

async function prepare(client: Client) {
  const [members, previous] = await Promise.all([
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('active', true)
      .order('member_order'),
    client
      .from('settlement_postings_read')
      .select('posting_date')
      .order('posting_date')
      .limit(1)
      .maybeSingle(),
  ]);
  expect(members.error).toBeNull();
  expect(previous.error).toBeNull();
  const people = household.parse(members.data);
  // Use um ano anterior aos postings da família para obter saldo anterior zero também em reexecuções.
  const year = Math.min(2000, Number(previous.data?.posting_date.slice(0, 4) ?? '2001') - 1);
  const month = `${String(year).padStart(4, '0')}-03`;
  const following = `${month.slice(0, 4)}-04`;
  const date = `${month}-15`;
  const tag = crypto.randomUUID().slice(0, 8);
  const cash = approved(
    await client.rpc('create_manual_account', {
      p_payload: { name: `Carteira E01 ${tag}`, type: 'CASH', ownership: 'JOINT', ownerId: null },
      ...command(),
    }),
    created,
  );
  const payments: string[] = [];
  for (const { name, cents, payer, policy } of expenses) {
    const description = `${name} E01 ${tag}`;
    const purchase: Purchase = {
      description,
      period: `${month}-01`,
      dueDate: date,
      total: cents,
      components: [{ description, kind: 'BASE', cents, policy }],
    };
    const previewPurchase = approved(
      await client.rpc('preview_commitment', { p_payload: purchase }),
      approvedJson,
    );
    const obligation = approved(
      await client.rpc('create_commitment', {
        p_payload: purchase,
        p_preview: previewPurchase,
        ...command(),
      }),
      created,
    );
    const movement = approved(
      await client.rpc('record_manual_entry', {
        p_payload: {
          accountId: cash.id,
          date,
          direction: 'OUT',
          cents,
          description,
          economicType: 'EXPENSE',
          payerId: people[payer].id,
          operatorId: null,
          categoryId: null,
          obligationId: obligation.id,
        },
        ...command(),
      }),
      created,
    );
    const payload = {
      transactionId: movement.id,
      date,
      confirmed: true,
      contributions: payer === 0 ? [cents, '0'] : ['0', cents],
    };
    const preview = approved(
      await client.rpc('preview_payment', { p_payload: payload }),
      paymentPreviewSchema,
    );
    expect(preview.accountType).toBe('CASH');
    const payment = approved(
      await client.rpc('record_payment', {
        p_payload: payload,
        p_preview: preview,
        ...command(preview.paymentVersion),
      }),
      created,
    );
    payments.push(payment.id);
  }

  const card = approved(
    await client.rpc('create_manual_account', {
      p_payload: {
        name: `Cartão E01 ${tag}`,
        type: 'CREDIT_CARD',
        ownership: 'INDIVIDUAL',
        ownerId: people[0].id,
      },
      ...command(),
    }),
    created,
  );
  const category = approved(
    await client.rpc('create_category', {
      p_payload: { name: `Consumo E01 ${tag}`, kind: 'CONSUMPTION' },
      ...command(),
    }),
    created,
  );
  const cardPurchase: CardPurchasePlanPayload = {
    accountId: card.id,
    categoryId: category.id,
    description: `Cartão aberto CT-28 ${tag}`,
    contractDate: date,
    totalCents: '15000',
    installmentCount: 1,
    firstPeriod: `${month}-01`,
    firstDueDate: `${month}-20`,
    responsibility: { mode: 'HALF' },
    adoptOccurrences: [],
  };
  const previewCard = approved(
    await client.rpc('preview_card_purchase_plan', { p_payload: cardPurchase }),
    approvedJson,
  );
  const plan = approved(
    await client.rpc('create_card_purchase_plan', {
      p_payload: cardPurchase,
      p_preview: previewCard,
      ...command(),
    }),
    created,
  );
  const occurrence = await client
    .from('obligations_read')
    .select('id')
    .eq('commitment_id', plan.id)
    .single();
  expect(occurrence.error).toBeNull();
  return {
    people,
    payments,
    month,
    following,
    cardPurchase,
    cardObligation: created.parse(occurrence.data).id,
  };
}

async function expectMoney(card: Locator, label: string, cents: string) {
  await expect(card.getByText(label, exact).locator('..')).toContainText(formatBRL(cents));
}

test('US-10-01 / CT-09 e CT-28: explica R$ 430 do E01, separa previsão e preserva a virada do mês', async ({
  page,
  context,
}) => {
  const client = await privateSession(context);
  try {
    const {
      people: [a, b],
      payments,
      month,
      following,
      cardPurchase,
      cardObligation,
    } = await prepare(client);
    const personalPayment = payments[2];
    const posting = await client
      .from('settlement_postings_read')
      .select('id')
      .eq('payment_id', personalPayment)
      .eq('member_id', a.id)
      .eq('kind', 'APPLY')
      .eq('payment_version', 1)
      .single();
    expect(posting.error).toBeNull();
    const postingId = z.uuid().parse(posting.data?.id);
    const panel = `/app/acerto?periodo=${month}`;
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(panel);
    await expect(
      page.getByRole('heading', { name: 'Acerto do casal', level: 1, exact: true }),
    ).toBeVisible();
    const main = page.getByRole('main');
    const balance = page.getByRole('region', { name: 'Saldo confirmado', exact: true });
    const direction = `${b.profiles.display_name} reembolsa ${a.profiles.display_name}`;
    const aBalance = page.getByTestId(`balance-${a.id}`);
    const bBalance = page.getByTestId(`balance-${b.id}`);
    await expect(balance).toContainText(direction);
    await expect(balance).toContainText(formatBRL('43000'));
    await expectMoney(aBalance, 'Saldo anterior', '0');
    await expectMoney(aBalance, 'Devido na base financiada', '87000');
    await expectMoney(aBalance, 'Pago na base financiada', '130000');
    await expectMoney(aBalance, 'Adiantamento líquido', '43000');
    await expectMoney(bBalance, 'Devido na base financiada', '73000');
    await expectMoney(bBalance, 'Pago na base financiada', '30000');
    await expectMoney(bBalance, 'Adiantamento líquido', '-43000');

    await page.getByRole('link', { name: 'Pular para o conteúdo', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(main).toBeFocused();
    const bases = page.getByRole('region', { name: 'Bases do acerto', exact: true });
    const paymentLinks = bases.getByRole('link', { name: 'Ver lançamento', exact: true });
    await expect(paymentLinks).toHaveCount(4);
    const source = paymentLinks.and(page.locator(`a[href^="/app/acerto/bases/${postingId}?"]`));
    await expect(source).toHaveAttribute('href', new RegExp(`periodo=${month}`));

    const forecast = bases.getByRole('link', { name: 'Previstas', exact: true });
    await forecast.focus();
    await page.keyboard.press('Enter');
    const forecastLine = bases
      .getByRole('listitem')
      .filter({ has: page.getByRole('heading', { name: cardPurchase.description, exact: true }) });
    await expect(forecastLine).toBeVisible();
    await expect(
      forecastLine.getByRole('link', { name: 'Ver obrigação', exact: true }),
    ).toHaveAttribute('href', new RegExp(`/app/compromissos/${cardObligation}\\?`));
    const forecastTotals = page.getByRole('region', { name: 'Previsão', exact: true });
    await expectMoney(forecastTotals, `Cota aprovada de ${a.profiles.display_name}`, '7500');
    await expectMoney(forecastTotals, `Cota aprovada de ${b.profiles.display_name}`, '7500');
    await expectMoney(aBalance, 'Crédito confirmado', '43000');
    await expectMoney(aBalance, 'Crédito provisório', '0');

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
          .analyze()
      ).violations,
    ).toEqual([]);

    await bases.getByRole('link', { name: 'Confirmadas', exact: true }).click();
    await expect(source).toBeVisible();
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page).toHaveURL(/ocultar=1/);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Mostrar valores', exact: true })).toBeVisible();
    await expect(main).not.toContainText(/430,00|1\.300,00/);
    await expect(main).not.toContainText(direction);
    await expect(source).toHaveAttribute('href', /ocultar=1/);
    await source.focus();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('heading', { name: 'Lançamento do acerto', exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/acerto/bases/${postingId}\\?.*ocultar=1`));

    const reversal = { p_id: personalPayment, p_date: `${following}-12`, p_version: 1 };
    const stamp = approved(
      await client.rpc('preview_payment_reversal', reversal),
      reversalPreviewSchema,
    );
    approved(
      await client.rpc('reverse_payment', {
        ...command(reversal.p_version),
        ...reversal,
        p_preview: stamp,
      }),
      created,
    );
    await page.goto(panel);
    await expect(balance).toContainText(formatBRL('43000'));
    const period = page.getByLabel('Período', exact);
    await period.fill(formatPeriod(following));
    await period.press('Tab');
    await expect(page).toHaveURL(new RegExp(`periodo=${following}`));
    await expectMoney(aBalance, 'Saldo anterior', '43000');
    await expectMoney(aBalance, 'Adiantamento líquido', '-30000');
    await expectMoney(aBalance, 'Crédito confirmado', '13000');
    await expect(balance).toContainText(formatBRL('13000'));
    const reversed = bases.getByRole('listitem').filter({ hasText: 'Pagamento revertido' });
    await reversed.getByRole('link', { name: 'Ver lançamento', exact: true }).click();
    await expect(page.getByText('Versão 2', exact)).toBeVisible();
    const original = page.getByRole('link', { name: 'Ver lançamento original', exact: true });
    await expect(original).toHaveAttribute('href', new RegExp(`/acerto/bases/${postingId}\\?`));
    await original.click();
    await expect(page.getByText('Versão 1', exact)).toBeVisible();
    await expect(page.getByText(/Pagamento aplicado.*Data contábil/)).toBeVisible();
  } finally {
    await clearFixtureMfa();
  }
});
