import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { z } from 'zod';
import { formatBRL } from '../../src/domain/money/format';
import { incomeBasisSchema } from '../../src/domain/money/income';
import { paymentPreviewSchema, reversalPreviewSchema } from '../../src/domain/money/payments';
import { parseResult } from '../../src/server/commands/result';
import { clearFixtureMfa, privateSession } from './local-auth';

type Client = Awaited<ReturnType<typeof privateSession>>;
const exact = { exact: true };
const id = z.object({ id: z.uuid() });
const json = z.record(z.string(), z.json());
const closurePreview = z.object({
  status: z.literal('OPEN'),
  version: z.literal(0),
  stamp: z.string().regex(/^[0-9a-f]{64}$/),
  checks: z.array(
    z.object({
      kind: z.string(),
      count: z.number(),
      cents: z.string().nullable(),
      required: z.boolean(),
    }),
  ),
});
const closureState = id.extend({
  snapshot: json,
  version: z.number().int().positive(),
  reopened_at: z.string().nullable(),
});

const command = (p_reason: string, p_version = 0) => ({
  p_key: crypto.randomUUID(),
  p_version,
  p_reason,
});

function approved<S extends z.ZodType>(raw: { data: unknown; error: unknown }, schema: S) {
  expect(raw.error).toBeNull();
  const result = parseResult(raw.data, schema);
  if (!result.ok) throw new Error(`${result.code} · ${result.message}`);
  return result.data;
}

function income(client: Client, member: string, period: string, cents: string, version = 0) {
  return client.rpc('set_income_period', {
    p_member: member,
    p_period: period,
    p_cents: cents,
    p_confirmed: true,
    ...command('Confirmar renda exclusivamente sintética', version),
  });
}

async function prepare(client: Client) {
  const [members, postings, incomes, priorClosures] = await Promise.all([
    client.from('household_members').select('id').eq('active', true).order('member_order'),
    client
      .from('settlement_postings_read')
      .select('posting_date')
      .order('posting_date')
      .limit(1)
      .maybeSingle(),
    client.from('income_periods_read').select('period').order('period').limit(1).maybeSingle(),
    client.from('period_closures').select('period').order('period').limit(1).maybeSingle(),
  ]);
  for (const response of [members, postings, incomes, priorClosures])
    expect(response.error).toBeNull();
  const [a, b] = z.tuple([id, id]).parse(members.data);
  // Os três meses da fixture ficam antes das rendas, postings e fechamentos existentes.
  const earliest = [postings.data?.posting_date, incomes.data?.period, priorClosures.data?.period];
  const year = String(
    Math.min(2001, ...earliest.map((day) => Number(day?.slice(0, 4) ?? '2001'))) - 1,
  ).padStart(4, '0');
  const projectedFrom = `${year}-02-01`;
  const month = `${year}-03`;
  const period = `${month}-01`;
  const next = `${year}-04-01`;
  const paidOn = `${month}-10`;
  const tag = crypto.randomUUID().slice(0, 8);
  for (const [member, cents] of [
    [a.id, '700000'],
    [b.id, '300000'],
  ])
    approved(await income(client, member, projectedFrom, cents), json);
  const basis = await client.rpc('read_income_basis', { p_period: period, p_projection: true });
  expect(basis.error).toBeNull();
  expect(incomeBasisSchema.parse(basis.data)).toMatchObject({
    status: 'projection',
    sourcePeriod: projectedFrom,
    weights: ['700000', '300000'],
  });

  async function purchase(description: string, total: string, dueDate: string) {
    const payload = {
      description,
      period,
      dueDate,
      total,
      components: [{ description, kind: 'BASE', cents: total, policy: { mode: 'HALF' } }],
    };
    const preview = approved(await client.rpc('preview_commitment', { p_payload: payload }), json);
    return approved(
      await client.rpc('create_commitment', {
        p_payload: payload,
        p_preview: preview,
        ...command('Aprovar obrigação sintética'),
      }),
      id,
    );
  }

  const description = `Despesa confirmada ${tag}`;
  const paid = await purchase(description, '10000', paidOn);
  const unpaid = await purchase(`Despesa em aberto ${tag}`, '7350', `${month}-18`);
  const wallet = approved(
    await client.rpc('create_manual_account', {
      p_payload: {
        name: `Carteira para fechamento ${tag}`,
        type: 'CASH',
        ownership: 'JOINT',
        ownerId: null,
      },
      ...command('Criar carteira sintética'),
    }),
    id,
  );
  const category = approved(
    await client.rpc('create_category', {
      p_payload: { name: `Consumo para fechamento ${tag}`, kind: 'CONSUMPTION' },
      ...command('Cadastrar categoria sintética'),
    }),
    id,
  );
  const movement = approved(
    await client.rpc('record_manual_entry', {
      p_payload: {
        accountId: wallet.id,
        date: paidOn,
        description,
        direction: 'OUT',
        cents: '10000',
        economicType: 'EXPENSE',
        payerId: a.id,
        operatorId: null,
        categoryId: category.id,
        obligationId: paid.id,
      },
      ...command('Registrar saída em espécie da fixture'),
    }),
    id,
  );
  const paymentPayload = {
    transactionId: movement.id,
    date: paidOn,
    confirmed: true,
    contributions: ['10000', '0'],
  };
  const preview = approved(
    await client.rpc('preview_payment', { p_payload: paymentPayload }),
    paymentPreviewSchema,
  );
  const payment = approved(
    await client.rpc('record_payment', {
      p_payload: paymentPayload,
      p_preview: preview,
      ...command('Confirmar pagamento em espécie da fixture', preview.paymentVersion),
    }),
    id,
  );

  return { month, period, next, paidOn, a, b, payment, unpaid, projectedFrom };
}

async function closure(client: Client, period: string) {
  const result = await client
    .from('period_closures')
    .select('id,version,snapshot,reopened_at')
    .eq('period', period)
    .maybeSingle();
  expect(result.error).toBeNull();
  return closureState.nullable().parse(result.data);
}

test('US-10-03 / CT-08, CT-36 e CT-48: aceita exceções, preserva a competência fechada e reabre com histórico', async ({
  page,
  context,
}) => {
  test.setTimeout(60_000);
  const client = await privateSession(context);
  try {
    const { month, period, next, paidOn, a, b, payment, unpaid, projectedFrom } =
      await prepare(client);
    const url = `/app/acerto/fechamento?periodo=${month}`;
    const pending = approved(
      await client.rpc('read_period_closure', { p_period: period }),
      closurePreview,
    );
    expect(
      pending.checks
        .filter(({ required }) => required)
        .map(({ kind }) => kind)
        .sort(),
    ).toEqual(['INCOME', 'OPEN_OBLIGATIONS']);
    expect(pending.checks.find(({ kind }) => kind === 'OPEN_OBLIGATIONS')).toMatchObject({
      count: 1,
      cents: '7350',
    });
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto(url);
    await expect(
      page.getByRole('heading', { name: 'Fechamento da competência', level: 1, exact: true }),
    ).toBeVisible();
    const checklist = page.getByRole('region', { name: 'Checklist de fechamento', exact: true });
    const acceptIncome = checklist.getByRole('checkbox', {
      name: 'Aceitar pendência: Renda sem confirmação',
      exact: true,
    });
    const acceptOpen = checklist.getByRole('checkbox', {
      name: 'Aceitar pendência: Obrigações em aberto',
      exact: true,
    });
    const reason = page.getByLabel('Justificativa', exact);
    const review = page.getByRole('button', { name: 'Revisar fechamento', exact: true });
    await expect(acceptIncome).not.toBeChecked();
    await expect(acceptOpen).not.toBeChecked();
    await acceptIncome.press('Space');
    const closeReason = 'Fechar a competência sintética com renda projetada e obrigação em aberto';
    await reason.fill(closeReason);
    await review.click();
    await expect(page.getByRole('main').getByRole('alert')).toContainText(
      'Revise e aceite cada pendência antes de fechar.',
    );
    await expect(acceptOpen).toBeFocused();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const rejected = await client.rpc('close_period', {
      p_period: period,
      p_acceptances: ['INCOME'],
      p_stamp: pending.stamp,
      ...command(closeReason),
    });
    expect(rejected.error).toBeNull();
    expect(rejected.data).toMatchObject({ ok: false, code: 'VALIDATION_ERROR' });
    expect(await closure(client, period)).toBeNull();

    await acceptOpen.press('Space');
    await review.press('Enter');
    const confirmation = page.getByRole('dialog', {
      name: 'Confirmar fechamento da competência',
      exact: true,
    });
    await expect(
      confirmation.getByRole('heading', {
        name: 'Confirmar fechamento da competência',
        exact: true,
      }),
    ).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(review).toBeFocused();
    await expect(reason).toHaveValue(closeReason);
    await expect(acceptIncome).toBeChecked();
    await expect(acceptOpen).toBeChecked();
    await review.press('Enter');
    await confirmation.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Competência fechada.', exact)).toBeFocused();

    const saved = await closure(client, period);
    if (!saved) throw new Error('O fechamento sintético não foi persistido.');
    expect(saved).toMatchObject({
      version: 1,
      reopened_at: null,
      snapshot: {
        incomeBasis: {
          status: 'projection',
          sourcePeriod: projectedFrom,
          weights: ['700000', '300000'],
        },
        settlement: {
          confirmed: { endingCredit: ['5000', '-5000'], paid: ['10000', '0'] },
          forecast: { approvedDue: ['3675', '3675'] },
        },
      },
    });
    const frozen = page.getByRole('region', { name: 'Snapshot do fechamento', exact: true });
    await expect(frozen).toContainText('Renda projetada');
    await expect(frozen).toContainText(formatBRL('5000'));
    await page.getByRole('button', { name: 'Ocultar valores', exact: true }).click();
    await expect(frozen).not.toContainText('50,00');
    await page.getByRole('button', { name: 'Mostrar valores', exact: true }).press('Enter');

    const openAllocations = await client
      .from('payment_allocations_read')
      .select('id', { head: true, count: 'exact' })
      .eq('obligation_id', unpaid.id);
    expect(openAllocations.error).toBeNull();
    expect(openAllocations.count).toBe(0);
    const stale = await client.rpc('reopen_period', {
      p_period: period,
      ...command('Reabertura com versão antiga', 0),
    });
    expect(stale.error).toBeNull();
    expect(stale.data).toMatchObject({ ok: false, code: 'VERSION_CONFLICT' });
    const closedIncome = await income(client, a.id, period, '900000');
    expect(closedIncome.error).toBeNull();
    expect(closedIncome.data).toMatchObject({ ok: false, code: 'PERIOD_CLOSED' });

    approved(await income(client, a.id, next, '900000'), json);
    approved(await income(client, b.id, next, '100000'), json);
    approved(await income(client, a.id, projectedFrom, '600000', 1), json);
    const updatedBasis = await client.rpc('read_income_basis', { p_period: projectedFrom });
    expect(updatedBasis.error).toBeNull();
    expect(incomeBasisSchema.parse(updatedBasis.data)).toMatchObject({
      status: 'confirmed',
      weights: ['600000', '300000'],
    });
    await page.goto(`/app/configuracoes/rendas?periodo=${month}`);
    await expect(page.getByTestId('income-basis')).toContainText(formatBRL('700000'));
    await expect(page.getByTestId('income-basis')).toContainText(
      'Projeção registrada no fechamento',
    );
    await page.getByRole('link', { name: 'Ver fechamento da competência', exact: true }).click();
    await expect(frozen).toBeVisible();
    const previewInClosed = await client.rpc('preview_payment_reversal', {
      p_id: payment.id,
      p_date: `${month}-20`,
      p_version: 1,
    });
    expect(previewInClosed.error).toBeNull();
    expect(previewInClosed.data).toMatchObject({ ok: false, code: 'PERIOD_CLOSED' });
    const reversalDate = `${next.slice(0, 7)}-10`;
    const reversal = { p_id: payment.id, p_date: reversalDate, p_version: 1 };
    const reversed = approved(
      await client.rpc('preview_payment_reversal', reversal),
      reversalPreviewSchema,
    );
    approved(
      await client.rpc('reverse_payment', {
        ...command('Ajustar pagamento anterior em competência aberta', reversal.p_version),
        ...reversal,
        p_preview: reversed,
      }),
      id,
    );
    const postings = await client
      .from('settlement_postings_read')
      .select('kind,posting_date,cents')
      .eq('payment_id', payment.id)
      .eq('member_id', a.id)
      .order('payment_version');
    expect(postings.error).toBeNull();
    expect(postings.data).toEqual([
      { kind: 'APPLY', posting_date: paidOn, cents: '5000' },
      { kind: 'REVERSE', posting_date: reversalDate, cents: '-5000' },
    ]);
    expect(await closure(client, period)).toEqual(saved);
    await page.reload();
    await expect(frozen).toContainText(formatBRL('5000'));
    await expect(frozen).toContainText('Renda projetada');
    await expect(frozen).toContainText(formatBRL('700000'));
    await expect(frozen).toContainText(formatBRL('7350'));
    const history = page.getByRole('region', { name: 'Histórico de fechamento', exact: true });
    await expect(history.getByRole('link', { name: 'Ver fechamento', exact: true })).toBeVisible();

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect(
      (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze())
        .violations,
    ).toEqual([]);

    const reopenReason = 'Reabrir para revisão documentada após o ajuste sintético';
    await reason.fill(reopenReason);
    await page.getByRole('button', { name: 'Revisar reabertura', exact: true }).press('Enter');
    const reopen = page.getByRole('dialog', {
      name: 'Confirmar reabertura da competência',
      exact: true,
    });
    await expect(
      reopen.getByRole('heading', { name: 'Confirmar reabertura da competência', exact: true }),
    ).toBeFocused();
    await reopen.getByRole('button', { name: 'Confirmar', exact: true }).click();
    await expect(page.getByText('Competência reaberta.', exact)).toBeFocused();
    expect(await closure(client, period)).toMatchObject({
      id: saved.id,
      snapshot: saved.snapshot,
      version: 2,
      reopened_at: expect.any(String),
    });
    await expect(history.getByRole('link', { name: 'Ver fechamento', exact: true })).toBeVisible();
    await history.getByRole('link', { name: 'Ver reabertura', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Detalhe da alteração', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('main')).toContainText(reopenReason);
    await expect(
      page.getByRole('heading', { name: 'Competência reaberta', exact: true }),
    ).toBeVisible();
    await page.getByRole('link', { name: 'Ver fechamento original', exact: true }).click();
    await expect(
      page.getByRole('heading', { name: 'Exceções aceitas', exact: true }),
    ).toBeVisible();
    await expect(page.getByRole('main')).toContainText('Renda sem confirmação');
    await page.getByRole('link', { name: 'Rastrear obrigações em aberto', exact: true }).click();
    const exceptions = page.getByRole('region', { name: 'Obrigações em aberto', exact: true });
    await expect(
      exceptions.getByRole('link', { name: `Abrir obrigação ${unpaid.id.slice(0, 8)}` }),
    ).toHaveAttribute('href', `/app/compromissos/${unpaid.id}?periodo=${month}`);
    await expect(exceptions).toContainText(formatBRL('7350'));
  } finally {
    await clearFixtureMfa();
  }
});
