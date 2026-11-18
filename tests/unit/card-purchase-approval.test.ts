import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { PurchaseSummary } from '@/components/purchase-summary';
import { previewCardPurchasePlan } from '@/domain/card-purchase-plans';
import { resolveIncomeBasis } from '@/domain/money/income';
import * as responsibility from '@/domain/money/responsibility';
import { reviewPayloadSchema, validateReviewPreview } from '@/domain/transaction-review';
import { reviewPayload, reviewPreview } from '../fixtures/transaction-review';

const members = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
] as const;
const basis = resolveIncomeBasis(
  '2026-11-01',
  members,
  members.map((memberId, index) => ({
    memberId,
    period: '2026-11-01',
    cents: index === 0 ? '70000' : '30000',
    confirmed: true,
    version: 2,
  })),
);
const terms = {
  accountId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  categoryId: reviewPayload.categoryId,
  description: 'Compra sintética parcelada',
  contractDate: '2026-11-20',
  totalCents: '100000',
  installmentCount: 3,
  firstPeriod: '2026-12-01',
  firstDueDate: '2026-12-31',
};
const ratio = previewCardPurchasePlan(
  { ...terms, responsibility: { mode: 'INCOME_RATIO' } },
  basis,
  members,
).occurrences[0].approval;
const half = previewCardPurchasePlan({ ...terms, responsibility: { mode: 'HALF' } }, basis, members)
  .occurrences[0].approval;
const component = ratio.components[0];
const expense = { ...reviewPayload, economicType: 'EXPENSE' };
const requested = reviewPayload.records[0];
const response = {
  ...reviewPreview.records[0],
  cents: ratio.total,
  direction: 'OUT',
  after: { ...reviewPreview.records[0].after, economicType: 'EXPENSE' },
};

it('preserva compra de novembro e renda confirmada em uma obrigação de dezembro', () => {
  const parsed = responsibility.obligationApprovalSchema.parse(ratio);
  expect(parsed).toEqual(ratio);
  expect(parsed.period).toBe('2026-12-01');
  expect(parsed.incomeBasis?.sourcePeriod).toBe('2026-11-01');
  expect(parsed.components[0].categoryId).toBe(terms.categoryId);
  expect(responsibility.obligationApprovalSchema.parse(half)).toEqual(half);
});

it.each([
  ['marcador nulo', { contract: null }],
  ['tipo desconhecido', { contract: { ...ratio.contract, kind: 'ONE_OFF' } }],
  ['data inválida', { contract: { ...ratio.contract, contractDate: '2026-02-30' } }],
  ['ID extra no marcador', { contract: { ...ratio.contract, planId: terms.accountId } }],
  ['componente sem natureza BASE', { components: [{ ...component, kind: 'FEE' }] }],
  ['mais de um componente', { components: [component, component] }],
  ['renda ausente', { incomeBasis: null }],
  ['renda projetada', { incomeBasis: { ...ratio.incomeBasis, status: 'projection' } }],
  [
    'competência da parcela no lugar da contratação',
    { incomeBasis: { ...ratio.incomeBasis, period: ratio.period } },
  ],
  [
    'origem diferente do mês da contratação',
    { incomeBasis: { ...ratio.incomeBasis, sourcePeriod: ratio.period } },
  ],
  [
    'integrantes em ordem diferente',
    { incomeBasis: { ...ratio.incomeBasis, members: [members[1], members[0]] } },
  ],
])('recusa snapshot contratual com %s', (_reason, change) => {
  expect(responsibility.obligationApprovalSchema.safeParse({ ...ratio, ...change }).success).toBe(
    false,
  );
});

it('mantém a aprovação avulsa e só permite rateio proporcional da própria competência', () => {
  const avulsa = responsibility.approvePurchase({ ...ratio, period: '2026-11-01' }, basis, members);
  const categorized = {
    ...avulsa,
    components: [{ ...avulsa.components[0], categoryId: null }],
  };
  expect(responsibility.obligationApprovalSchema.parse(categorized)).toEqual(categorized);
  expect(responsibility.approvalSchema.parse(avulsa)).toEqual(avulsa);
  expect(() => responsibility.approvePurchase(ratio, basis, members)).toThrow('competência');
});

it('mantém contrato e categoria ao revisar vínculo com uma obrigação existente', () => {
  const link = { obligationId: terms.accountId, obligationVersion: 4 };
  const parsed = validateReviewPreview(
    { ...expense, records: [{ ...requested, ...link }] },
    { count: 1, records: [{ ...response, ...link, purchase: ratio }] },
  );
  expect(parsed.records[0].purchase).toEqual(ratio);
});

it('recusa marcador de plano enviado como insumo de nova compra avulsa', () => {
  const payload = { ...expense, records: [{ ...requested, purchase: half }] };
  expect(reviewPayloadSchema.safeParse(payload).success).toBe(false);
});

it('recusa snapshot de plano na resposta de uma nova compra avulsa', () => {
  const { contract, ...avulsa } = half;
  const payload = { ...expense, records: [{ ...requested, purchase: avulsa }] };
  expect(reviewPayloadSchema.safeParse(payload).success).toBe(true);
  expect(() =>
    validateReviewPreview(payload, {
      count: 1,
      records: [{ ...response, purchase: { ...avulsa, contract } }],
    }),
  ).toThrow();
});

it('exibe data da compra e renda da contratação junto à competência da parcela', () => {
  const html = renderToStaticMarkup(
    createElement(PurchaseSummary, { approval: ratio, names: ['Pessoa A', 'Pessoa B'] }),
  );
  expect(html).toContain('Competência 12/2026');
  expect(html).toContain('Data da compra');
  expect(html).toContain('20/11/2026');
  expect(html).toContain('Rendas confirmadas da contratação');
  expect(html).toContain('11/2026');
});
