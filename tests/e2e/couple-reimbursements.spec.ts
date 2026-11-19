import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { formatCivil } from '../../src/domain/dates/civil';
import { formatBRL } from '../../src/domain/money/format';
import { paymentPreviewSchema } from '../../src/domain/money/payments';
import { monthlyPlanSchema } from '../../src/domain/monthly-plan';
import { transferPreviewSchema, type TransferPayload } from '../../src/domain/transfers';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const id = z.object({ id: z.uuid() });
const json = z.record(z.string(), z.json());
const leg = id.extend({
  version: z.number().int().positive(),
  direction: z.enum(['IN', 'OUT']),
  source: z.literal('CSV'),
  status: z.literal('POSTED'),
});
type Leg = z.infer<typeof leg>;
const exact = { exact: true };
const e01 = [
  ['Supermercado', '100000', '70000', '30000', 0],
  ['Jantar', '20000', '10000', '10000', 1],
  ['Compra pessoal de B', '30000', '0', '30000', 0],
  ['Internet', '10000', '7000', '3000', 1],
] as const;

const command = (version = 0) => ({
  p_version: version,
  p_key: crypto.randomUUID(),
  p_reason: 'Conferência do reembolso sintético',
});

function approved<S extends z.ZodType>(raw: { data: unknown; error: unknown }, schema: S) {
  expect(raw.error).toBeNull();
  const result = parseResult(raw.data, schema);
  if (!result.ok) throw new Error(`${result.code} · ${result.message}`);
  return result.data;
}

async function setup(client: Client) {
  const [memberRows, global, oldest] = await Promise.all([
    client.from('household_members').select('id').eq('active', true).order('member_order'),
    client.from('settlement_balances_read').select('member_id,confirmed'),
    client
      .from('settlement_postings_read')
      .select('posting_date')
      .order('posting_date')
      .limit(1)
      .maybeSingle(),
  ]);
  expect(memberRows.error).toBeNull();
  expect(oldest.error).toBeNull();
  expect(global.error).toBeNull();
  const [first, second] = z.tuple([id, id]).parse(memberRows.data);
  const globalRows = z
    .array(z.object({ member_id: z.uuid(), confirmed: z.string() }))
    .parse(global.data);
  // Alinhe os papéis com a direção global existente, pois ela também limita a baixa.
  const flipped =
    BigInt(globalRows.find(({ member_id }) => member_id === first.id)?.confirmed ?? '0') < 0n;
  const members = flipped ? ([second, first] as const) : ([first, second] as const);
  // Cada reexecução anterior aos postings existentes começa sem saldo transportado da fixture.
  const year = String(
    Math.min(2000, Number(oldest.data?.posting_date.slice(0, 4) ?? '2001') - 1),
  ).padStart(4, '0');
  const month = `${year}-03`;
  const period = `${month}-01`;
  const date = `${month}-15`;
  const tag = crypto.randomUUID().slice(0, 8);

  async function account(name: string, type: 'BANK' | 'CASH', ownerId: string | null) {
    return approved(
      await client.rpc('create_manual_account', {
        p_payload: {
          name: `${name} ${tag}`,
          type,
          ownerId,
          ownership: ownerId ? 'INDIVIDUAL' : 'JOINT',
        },
        ...command(),
      }),
      id,
    ).id;
  }

  const [cash, sending, receiving] = await Promise.all([
    account('Carteira E01', 'CASH', null),
    account('Banco B reembolso', 'BANK', members[1].id),
    account('Banco A reembolso', 'BANK', members[0].id),
  ]);

  for (const [name, cents, dueA, dueB, payer] of e01) {
    const description = `${name} E01 ${tag}`;
    const purchase = {
      description,
      period,
      dueDate: date,
      total: cents,
      components: [
        {
          description,
          kind: 'BASE',
          cents,
          policy: { mode: 'CUSTOM_AMOUNT', amounts: flipped ? [dueB, dueA] : [dueA, dueB] },
        },
      ],
    };
    const purchaseReview = approved(
      await client.rpc('preview_commitment', { p_payload: purchase }),
      json,
    );
    const obligation = approved(
      await client.rpc('create_commitment', {
        p_payload: purchase,
        p_preview: purchaseReview,
        ...command(),
      }),
      id,
    );
    const expense = approved(
      await client.rpc('record_manual_entry', {
        p_payload: {
          accountId: cash,
          description,
          date,
          direction: 'OUT',
          cents,
          economicType: 'EXPENSE',
          payerId: members[payer].id,
          operatorId: null,
          categoryId: null,
          obligationId: obligation.id,
        },
        ...command(),
      }),
      id,
    );
    const payload = {
      transactionId: expense.id,
      date,
      confirmed: true,
      contributions: members[payer].id === first.id ? [cents, '0'] : ['0', cents],
    };
    const preview = approved(
      await client.rpc('preview_payment', { p_payload: payload }),
      paymentPreviewSchema,
    );
    approved(
      await client.rpc('record_payment', {
        p_payload: payload,
        p_preview: preview,
        ...command(preview.paymentVersion),
      }),
      id,
    );
  }

  return { members, month, period, year, tag, sending, receiving, flipped };
}

async function importCsv(page: Page, accountId: string, month: string, rows: string[]) {
  await page.goto(`/app/importacoes/nova?periodo=${month}`);
  const form = page.getByRole('form', { name: 'Preparar importação de extrato', exact: true });
  await form.getByLabel('Conta do extrato', exact).selectOption(accountId);
  await form.getByLabel('Formato do arquivo', exact).selectOption('CSV');
  await form.getByLabel('Arquivo sintético', exact).setInputFiles({
    name: 'reembolso-sintetico.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(`Data;Descrição;Valor\n${rows.join('\n')}\n`),
  });
  await form.getByRole('button', { name: 'Gerar prévia', exact: true }).click();
  await page
    .getByLabel('Motivo da importação', exact)
    .fill('Conferir pontas do reembolso sintético');
  await page.getByRole('button', { name: 'Revisar importação', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Resumo da importação', exact: true }),
  ).toBeVisible();
}

async function readLeg(client: Client, accountId: string, description: string) {
  const result = await client
    .from('review_transactions_read')
    .select('id,version,direction,source,status')
    .eq('account_id', accountId)
    .eq('description', description)
    .single();
  expect(result.error).toBeNull();
  return leg.parse(result.data);
}

async function link(
  client: Client,
  fromMemberId: string,
  toMemberId: string,
  outgoing: Leg | null,
  incoming?: Leg,
  linkId?: string,
) {
  const pointer = ({ id, version }: Leg) => ({ id, version });
  const payload: TransferPayload = {
    id: linkId ?? null,
    kind: 'COUPLE_SETTLEMENT',
    outgoing: outgoing ? pointer(outgoing) : null,
    incoming: incoming ? pointer(incoming) : null,
    fromMemberId,
    toMemberId,
  };
  const preview = approved(
    await client.rpc('preview_transfer_link', { p_payload: payload }),
    transferPreviewSchema,
  );
  return approved(
    await client.rpc('save_transfer_link', {
      p_payload: payload,
      p_preview: preview,
      ...command(preview.version),
    }),
    id,
  ).id;
}

const reimbursementRead = z.object({
  status: z.enum(['CONFIRMED', 'REVERSED']),
  version: z.number().int().positive(),
  transferVersion: z.number().int().positive(),
  pendingCents: z.string(),
});

async function previewReimbursement(page: Page, reason: string) {
  await page.getByLabel('Justificativa', exact).fill(reason);
  const trigger = page.getByRole('button', { name: 'Revisar reembolso', exact: true });
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Confirmar reembolso', exact: true });
  await expect(
    dialog.getByRole('heading', { name: 'Confirmar reembolso', exact: true }),
  ).toBeFocused();
  return dialog;
}

async function spendingAndIncome(client: Client, period: string) {
  const plan = approved(
    await client.rpc('read_monthly_plan', { p_period: period, p_page: 1 }),
    monthlyPlanSchema,
  );
  return {
    consumption: plan.categories.rows.map(({ id, knownCents }) => ({ id, knownCents })),
    income: plan.confirmedIncomeCents,
  };
}

test('US-10-02 / CT-09, CT-46 e CT-54: duas pontas zeram o E01 uma vez, com parcial, excesso e correção explícitos', async ({
  page,
  context,
}) => {
  test.setTimeout(75_000);
  const client = await privateSession(context);
  try {
    const {
      members: [a, b],
      month,
      period,
      year,
      tag,
      sending,
      receiving,
      flipped,
    } = await setup(client);
    const panel = `/app/acerto?periodo=${month}`;

    const balance = page.getByRole('region', { name: 'Saldo confirmado', exact: true });
    const [first, partial, extra, other, missingDebit] = [
      'Saída integral',
      'Saída parcial',
      'Saída excedente',
      'Entrada espelho',
      'Entrada aguardando saída',
    ].map((name) => `${name} ${tag}`);
    const budget = () =>
      Promise.all([spendingAndIncome(client, period), spendingAndIncome(client, `${year}-04-01`)]);
    const before = await budget();
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(panel);
    await expect(balance).toContainText(formatBRL('43000'));

    await importCsv(page, sending, month, [
      `${formatCivil(`${month}-20`)};${first};-430,00`,
      `${formatCivil(`${month}-22`)};${partial};-150,00`,
      `${formatCivil(`${month}-23`)};${extra};-300,00`,
    ]);
    const firstLeg = await readLeg(client, sending, first);
    const transferId = await link(client, b.id, a.id, firstLeg);
    await page.goto(`/app/lancamentos/${firstLeg.id}?periodo=${month}`);
    const movementLink = page.getByRole('link', { name: 'Ver reembolso do casal', exact: true });
    await expect(movementLink).toHaveAttribute(
      'href',
      new RegExp(`/app/acerto/reembolsos/${transferId}\\?.*periodo=${month}`),
    );
    await movementLink.click();
    await expect(
      page.getByRole('heading', { name: 'Reembolso do casal', level: 1, exact: true }),
    ).toBeVisible();
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(page.getByRole('main')).not.toContainText('430,00');
    await expect(page.getByRole('button', { name: 'Revisar reembolso', exact: true })).toHaveCount(
      0,
    );
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).press('Enter');
    const exactPreview = await previewReimbursement(page, 'Confirmar a saída integral do E01');
    await expect(exactPreview).toContainText(formatBRL('43000'));
    await exactPreview.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Reembolso registrado.', exact)).toBeFocused();
    await page.goto(panel);
    await expect(balance).toContainText('Saldo zerado');

    await importCsv(page, receiving, `${year}-04`, [
      `01/04/${year};${other};430,00`,
      `02/04/${year};${missingDebit};11,00`,
    ]);
    const unpaired = await link(
      client,
      b.id,
      a.id,
      null,
      await readLeg(client, receiving, missingDebit),
    );
    approved(
      await client.rpc('read_couple_reimbursement', { p_id: unpaired }),
      z.object({ status: z.literal('PENDING'), proofStatus: z.literal('AWAITING_OUTGOING') }),
    );
    const unavailable = await client.rpc('preview_couple_reimbursement', { p_id: unpaired });
    expect(unavailable.error).toBeNull();
    expect(unavailable.data).toMatchObject({ ok: false });
    const secondLeg = await readLeg(client, receiving, other);
    expect(
      await link(client, b.id, a.id, await readLeg(client, sending, first), secondLeg, transferId),
    ).toBe(transferId);
    const transfer = await client
      .from('transfer_links_read')
      .select('state,version,outgoing_transaction_id,incoming_transaction_id')
      .eq('id', transferId)
      .single();
    expect(transfer.error).toBeNull();
    expect(transfer.data).toEqual({
      state: 'LINKED',
      version: 2,
      outgoing_transaction_id: firstLeg.id,
      incoming_transaction_id: secondLeg.id,
    });
    const joined = approved(
      await client.rpc('read_couple_reimbursement', { p_id: transferId }),
      reimbursementRead,
    );
    expect(joined).toEqual({
      status: 'CONFIRMED',
      version: 1,
      transferVersion: 2,
      pendingCents: '0',
    });
    await page.goto(`/app/lancamentos/${secondLeg.id}?periodo=${month}`);
    await expect(movementLink).toHaveAttribute(
      'href',
      new RegExp(`/app/acerto/reembolsos/${transferId}\\?.*periodo=${month}`),
    );
    await page.goto(panel);
    await expect(balance).toContainText('Saldo zerado');
    expect(await budget()).toEqual(before);

    const reverseFirst = { p_id: transferId, p_date: `${month}-21` };
    const reverseReview = approved(
      await client.rpc('preview_couple_reimbursement_reversal', reverseFirst),
      json,
    );
    approved(
      await client.rpc('reverse_couple_reimbursement', {
        ...reverseFirst,
        p_preview: reverseReview,
        ...command(1),
      }),
      id,
    );
    const partialLeg = await readLeg(client, sending, partial);
    const partialId = await link(client, b.id, a.id, partialLeg);
    const partialPreview = approved(
      await client.rpc('preview_couple_reimbursement', { p_id: partialId }),
      json,
    );
    expect(partialPreview).toMatchObject({
      appliedCents: '15000',
      excessCents: '0',
      creditsDelta: flipped ? ['15000', '-15000'] : ['-15000', '15000'],
    });
    const payment = { p_id: partialId, p_excess: null, p_preview: partialPreview, ...command() };
    const saved = await client.rpc('record_couple_reimbursement', payment);
    expect(approved(saved, id).id).toBe(partialId);
    const replay = await client.rpc('record_couple_reimbursement', payment);
    expect(replay.error).toBeNull();
    expect(replay.data).toEqual(saved.data);
    const conflict = await client.rpc('record_couple_reimbursement', {
      ...payment,
      p_reason: 'Motivo diferente na mesma chave sintética',
    });
    expect(conflict.error).toBeNull();
    expect(conflict.data).toMatchObject({ ok: false, code: 'IDEMPOTENCY_CONFLICT' });

    const extraLeg = await readLeg(client, sending, extra);
    const extraId = await link(client, b.id, a.id, extraLeg);
    await page.goto(`/app/acerto/reembolsos?periodo=${month}`);
    await expect(
      page.getByRole('heading', { name: 'Reembolsos do casal', level: 1, exact: true }),
    ).toBeVisible();
    const candidate = page
      .getByRole('link')
      .and(page.locator(`a[href^="/app/acerto/reembolsos/${extraId}?"]`));
    await candidate.click();
    const excessReview = await previewReimbursement(
      page,
      'Preservar o excedente da transferência sintética',
    );
    await expect(
      excessReview.getByText('Valor que baixa o saldo', exact).locator('..'),
    ).toContainText(formatBRL('28000'));
    await expect(excessReview.getByText('Excedente pendente', exact).locator('..')).toContainText(
      formatBRL('2000'),
    );
    const keepPending = excessReview.getByRole('checkbox', {
      name: 'Manter excedente pendente',
      exact: true,
    });
    const confirm = excessReview.getByRole('button', { name: 'Confirmar', exact: true });
    await expect(keepPending).not.toBeChecked();
    await confirm.click();
    await expect(excessReview.getByRole('alert')).toContainText(
      'Confirme que o excedente deverá permanecer pendente',
    );
    approved(
      await client.rpc('read_couple_reimbursement', { p_id: extraId }),
      z.object({ status: z.literal('PENDING'), version: z.literal(0) }),
    );
    await expect(keepPending).toBeFocused();
    await page.keyboard.press('Space');
    await expect(keepPending).toBeChecked();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);
    await confirm.press('Enter');
    await expect(page.getByText('Reembolso registrado.', exact)).toBeFocused();
    const withExcess = approved(
      await client.rpc('read_couple_reimbursement', { p_id: extraId }),
      reimbursementRead,
    );
    expect(withExcess).toMatchObject({ status: 'CONFIRMED', version: 1, pendingCents: '2000' });

    await page.reload();
    await page.getByLabel('Data contábil da reversão', exact).fill(formatCivil(`${month}-24`));
    await page
      .getByLabel('Justificativa', exact)
      .fill('Corrigir a aplicação do envio em competência aberta');
    await page.getByRole('button', { name: 'Revisar reversão', exact: true }).click();
    const reversal = page.getByRole('dialog', {
      name: 'Confirmar reversão do reembolso',
      exact: true,
    });
    await reversal.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Reversão registrada.', exact)).toBeFocused();
    expect(
      approved(await client.rpc('read_couple_reimbursement', { p_id: extraId }), reimbursementRead),
    ).toMatchObject({ status: 'REVERSED', version: 2 });
    await page.goto(panel);
    await expect(balance).toContainText(formatBRL('28000'));
    expect(await budget()).toEqual(before);

    const events = await client
      .from('audit_events')
      .select('id,action')
      .eq('entity_id', extraId)
      .in('action', ['reimbursement.record', 'reimbursement.reverse']);
    expect(events.error).toBeNull();
    const entries = z
      .array(id.extend({ action: z.string() }))
      .length(2)
      .parse(events.data);
    const recorded = entries.find(({ action }) => action === 'reimbursement.record')!;
    const reversed = entries.find(({ action }) => action === 'reimbursement.reverse')!;
    await page.goto(`/app/configuracoes/historico/${reversed.id}?periodo=${month}`);
    await expect(
      page.getByRole('link', { name: 'Ver confirmação original', exact: true }),
    ).toHaveAttribute('href', new RegExp(`/app/configuracoes/historico/${recorded.id}\\?`));
  } finally {
    await clearFixtureMfa();
  }
});
