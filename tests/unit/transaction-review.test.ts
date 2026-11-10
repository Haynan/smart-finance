import { expect, test } from 'vitest';
import { approvePurchase } from '@/domain/money/responsibility';
import { reviewPreview as incomingPreview } from '../fixtures/transaction-review';
import {
  parseReviewFilters,
  reviewQuery,
  reviewPayloadSchema,
  validateReviewPreview,
} from '@/domain/transaction-review';

const id = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const purchase = {
  description: 'Compra sintética',
  period: '2026-11-01',
  dueDate: '2026-11-10',
  total: '10001',
  components: [
    {
      description: 'Parte compartilhada',
      kind: 'BASE',
      cents: '10001',
      policy: { mode: 'HALF' },
      categoryId: other,
    },
  ],
};
const payload = {
  records: [{ id, version: 3, purchase: null, obligationId: null, obligationVersion: null }],
  economicType: 'INCOME',
  categoryId: other,
  operatorId: null,
};

test('filtros preservam busca, origem, revisão independente, responsável e página', () => {
  const parsed = parseReviewFilters(
    {
      periodo: '2026-12',
      pagina: '2',
      busca: '  compra %_ sintética  ',
      conta: id,
      origem: 'CSV',
      bancario: 'PENDING',
      revisao: 'NEEDS_REVIEW',
      responsabilidade: 'SHARED',
    },
    '2026-11',
  );
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(parsed.data).toEqual({
    period: '2026-12-01',
    page: 2,
    search: 'compra %_ sintética',
    accountId: id,
    source: 'CSV',
    bankStatus: 'PENDING',
    reviewState: 'NEEDS_REVIEW',
    responsibility: 'SHARED',
  });
  const query = Object.fromEntries(new URLSearchParams(reviewQuery(parsed.data)));
  expect(parseReviewFilters(query, '2026-11')).toEqual(parsed);
});

test.each([
  { periodo: '2026-13' },
  { pagina: '0' },
  { pagina: '100001' },
  { origem: 'FILE' },
  { bancario: 'CONFIRMED' },
  { revisao: 'APPROVED' },
  { responsabilidade: 'INVENTED' },
  { conta: 'outra família' },
  { busca: 'x'.repeat(101) },
  { busca: 'linha\ncomando' },
  { origem: ['CSV', 'OFX'] },
])('filtro inválido falha fechado: %j', (input) => {
  expect(parseReviewFilters(input, '2026-11').success).toBe(false);
});

test('ausência de filtros usa só a competência explícita, página 1 e estado neutro', () => {
  const parsed = parseReviewFilters({ ocultar: '1', perspectiva: 'b' }, '2026-11');
  expect(parsed.success).toBe(true);
  if (!parsed.success) return;
  expect(reviewQuery(parsed.data)).toBe('periodo=2026-11');
});

test('seleção exige IDs únicos, versões atuais e no máximo 50 registros', () => {
  expect(reviewPayloadSchema.safeParse(payload).success).toBe(true);
  expect(reviewPayloadSchema.safeParse({ ...payload, records: [] }).success).toBe(false);
  expect(
    reviewPayloadSchema.safeParse({ ...payload, records: [...payload.records, ...payload.records] })
      .success,
  ).toBe(false);
  expect(
    reviewPayloadSchema.safeParse({ ...payload, records: [{ ...payload.records[0], version: 0 }] })
      .success,
  ).toBe(false);
  expect(
    reviewPayloadSchema.safeParse({ ...payload, records: Array(51).fill(payload.records[0]) })
      .success,
  ).toBe(false);
});

test('compra preserva categoria por componente e recusa compra e vínculo simultâneos', () => {
  const input = {
    ...payload,
    economicType: 'EXPENSE',
    records: [{ ...payload.records[0], purchase }],
  };
  const parsed = reviewPayloadSchema.parse(input);
  expect(parsed.records[0].purchase?.components[0].categoryId).toBe(other);
  expect(
    reviewPayloadSchema.safeParse({
      ...input,
      records: [{ ...input.records[0], obligationId: other, obligationVersion: 1 }],
    }).success,
  ).toBe(false);
  expect(
    reviewPayloadSchema.safeParse({
      ...payload,
      records: [{ ...payload.records[0], obligationId: other, obligationVersion: null }],
    }).success,
  ).toBe(false);
  expect(reviewPayloadSchema.safeParse({ ...input, economicType: 'INCOME' }).success).toBe(false);
});

test('prévia deve corresponder exatamente aos selecionados, versões e resultado pedido', () => {
  const preview = {
    count: 1,
    records: [
      {
        id,
        version: 3,
        description: 'Entrada sintética',
        cents: '10001',
        direction: 'IN',
        source: 'CSV',
        status: 'PENDING',
        before: {
          economicType: 'UNCLASSIFIED',
          categoryId: null,
          operatorId: null,
          reviewState: 'UNREVIEWED',
        },
        after: {
          economicType: 'INCOME',
          categoryId: other,
          operatorId: null,
          reviewState: 'CONFIRMED',
        },
        purchase: null,
        obligationId: null,
        obligationVersion: null,
      },
    ],
  };
  expect(validateReviewPreview(payload, preview)).toEqual(preview);
  expect(() => validateReviewPreview(payload, { ...preview, count: 2 })).toThrow();
  expect(() =>
    validateReviewPreview(payload, { ...preview, records: [{ ...preview.records[0], id: other }] }),
  ).toThrow();
  expect(() =>
    validateReviewPreview(payload, {
      ...preview,
      records: [{ ...preview.records[0], version: 2 }],
    }),
  ).toThrow();
  expect(() =>
    validateReviewPreview(payload, {
      ...preview,
      records: [{ ...preview.records[0], after: { ...preview.records[0].after, categoryId: id } }],
    }),
  ).toThrow();
});

test('prévia de compra recalcula centavos/rateio e valida categoria de cada componente', () => {
  const input = {
    ...payload,
    economicType: 'EXPENSE',
    records: [{ ...payload.records[0], purchase }],
  };
  const approval = approvePurchase(
    purchase,
    { status: 'unavailable', period: purchase.period, sourcePeriod: null, reason: 'MISSING' },
    [id, other],
  );
  const classified = {
    ...incomingPreview,
    records: [
      {
        ...incomingPreview.records[0],
        direction: 'OUT',
        after: { ...incomingPreview.records[0].after, economicType: 'EXPENSE' },
        purchase: {
          ...approval,
          components: approval.components.map((component) => ({ ...component, categoryId: other })),
        },
      },
    ],
  };
  expect(validateReviewPreview(input, classified).records[0].purchase?.shares).toEqual([
    '5001',
    '5000',
  ]);
  expect(() =>
    validateReviewPreview(input, {
      ...classified,
      records: [{ ...classified.records[0], cents: '10000' }],
    }),
  ).toThrow('valor do movimento');
  expect(() =>
    validateReviewPreview(input, {
      ...classified,
      records: [{ ...classified.records[0], purchase: null }],
    }),
  ).toThrow('valor do movimento');
  expect(() =>
    validateReviewPreview(input, {
      ...classified,
      records: [
        {
          ...classified.records[0],
          purchase: { ...classified.records[0].purchase, shares: ['5000', '5001'] },
        },
      ],
    }),
  ).toThrow('rateio');
  expect(() =>
    validateReviewPreview(input, {
      ...classified,
      records: [
        {
          ...classified.records[0],
          purchase: {
            ...classified.records[0].purchase,
            components: [{ ...classified.records[0].purchase.components[0], categoryId: id }],
          },
        },
      ],
    }),
  ).toThrow('categorias');
  const noComponentCategory = {
    ...input,
    records: [
      {
        ...input.records[0],
        purchase: {
          ...purchase,
          components: purchase.components.map((component) => ({ ...component, categoryId: null })),
        },
      },
    ],
  };
  expect(validateReviewPreview(noComponentCategory, classified).count).toBe(1);
});

test('prévia de vínculo mantém snapshot aprovado e versão da obrigação selecionada', () => {
  const input = {
    ...payload,
    economicType: 'EXPENSE',
    records: [{ ...payload.records[0], obligationId: other, obligationVersion: 4 }],
  };
  const preview = {
    ...incomingPreview,
    records: [
      {
        ...incomingPreview.records[0],
        direction: 'OUT',
        after: { ...incomingPreview.records[0].after, economicType: 'EXPENSE' },
        obligationId: other,
        obligationVersion: 4,
      },
    ],
  };
  expect(validateReviewPreview(input, preview).records[0].obligationId).toBe(other);
  expect(() =>
    validateReviewPreview(input, {
      ...preview,
      records: [{ ...preview.records[0], obligationId: id }],
    }),
  ).toThrow('vínculo');
  expect(() =>
    validateReviewPreview(input, {
      ...preview,
      records: [{ ...preview.records[0], obligationVersion: 5 }],
    }),
  ).toThrow('mudou');
});
