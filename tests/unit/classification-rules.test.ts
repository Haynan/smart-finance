import { expect, test } from 'vitest';
import {
  rulePayloadSchema,
  normalizeRuleDescription,
  validateRuleApplicationPreview,
} from '@/domain/classification-rules';
import {
  reviewId,
  reviewOtherId,
  reviewPayload,
  reviewPreview,
} from '../fixtures/transaction-review';

const rule = {
  name: 'Mercado sintético',
  priority: 20,
  criteria: {
    description: '  ＭＥＲＣＡＤＯ\u00a0  próximo  ',
    accountId: null,
    counterpartyTransactionId: null,
    minCents: '100',
    maxCents: '999999999999999',
  },
  classification: { economicType: 'INCOME', categoryId: reviewId, operatorId: null, policy: null },
};

test('regra começa em sugestão e normaliza descrição sem transformar texto em expressão', () => {
  expect(normalizeRuleDescription('  ＭＥＲＣＡＤＯ\u00a0  próximo  ')).toBe('mercado próximo');
  const parsed = rulePayloadSchema.parse(rule);
  expect(parsed.mode).toBe('SUGGESTION');
  expect(parsed.dateBasisConfirmed).toBe(false);
  expect(parsed.criteria.description).toBe('mercado próximo');
  expect(normalizeRuleDescription('%_.* [x]')).toBe('%_.* [x]');
});

test('nome e critério rejeitam controles e formatação invisível antes da normalização', () => {
  for (const name of ['Regra\u200b', 'Regra\uFEFF', 'Regra\ninválida'])
    expect(rulePayloadSchema.safeParse({ ...rule, name }).success).toBe(false);
  expect(
    rulePayloadSchema.safeParse({
      ...rule,
      criteria: { ...rule.criteria, description: 'mercado\uFEFF' },
    }).success,
  ).toBe(false);
});

test('regra exige critério explícito e faixa inclusiva exata em centavos', () => {
  expect(rulePayloadSchema.safeParse(rule).success).toBe(true);
  expect(
    rulePayloadSchema.safeParse({
      ...rule,
      criteria: { ...rule.criteria, minCents: '101', maxCents: '101' },
    }).success,
  ).toBe(true);
  for (const criteria of [
    {
      description: null,
      accountId: null,
      counterpartyTransactionId: null,
      minCents: null,
      maxCents: null,
    },
    { ...rule.criteria, minCents: '102', maxCents: '101' },
    { ...rule.criteria, minCents: '1.01' },
    { ...rule.criteria, maxCents: '1000000000000000' },
    { ...rule.criteria, description: 'texto\ncontrolado' },
    { ...rule.criteria, counterpartyTransactionId: 'CPF não é ID de movimento' },
  ])
    expect(rulePayloadSchema.safeParse({ ...rule, criteria }).success).toBe(false);
});

test('AUTO consumo exige datas assumidas explicitamente e política; demais tipos não carregam rateio', () => {
  const expense = {
    ...rule,
    classification: { ...rule.classification, economicType: 'EXPENSE', policy: { mode: 'HALF' } },
  };
  expect(rulePayloadSchema.safeParse(expense).success).toBe(true);
  expect(rulePayloadSchema.safeParse({ ...expense, mode: 'AUTO' }).success).toBe(false);
  expect(
    rulePayloadSchema.safeParse({ ...expense, mode: 'AUTO', dateBasisConfirmed: true }).success,
  ).toBe(true);
  expect(
    rulePayloadSchema.safeParse({
      ...expense,
      classification: { ...expense.classification, policy: null },
    }).success,
  ).toBe(false);
  expect(
    rulePayloadSchema.safeParse({
      ...rule,
      classification: { ...rule.classification, policy: { mode: 'PERSONAL_A' } },
    }).success,
  ).toBe(false);
  expect(rulePayloadSchema.safeParse({ ...rule, householdId: reviewId }).success).toBe(false);
});

test('prévia de regra não pode mudar seleção/versões/regra nem rateio aprovado', () => {
  const input = { ruleId: reviewOtherId, records: [{ id: reviewId, version: 3 }] };
  const preview = {
    rule: { id: reviewOtherId, version: 1, name: 'Entrada sintética' },
    payload: reviewPayload,
    classification: reviewPreview,
  };
  expect(validateRuleApplicationPreview(input, preview)).toEqual(preview);
  expect(() =>
    validateRuleApplicationPreview(input, { ...preview, rule: { ...preview.rule, id: reviewId } }),
  ).toThrow();
  expect(() =>
    validateRuleApplicationPreview(input, {
      ...preview,
      payload: { ...reviewPayload, records: [{ ...reviewPayload.records[0], version: 2 }] },
    }),
  ).toThrow();
  expect(() =>
    validateRuleApplicationPreview(input, {
      ...preview,
      classification: { ...reviewPreview, count: 2 },
    }),
  ).toThrow();
});

test('políticas fixas inválidas são recusadas antes de existir valor do movimento', () => {
  const withPolicy = (policy: unknown) => ({
    ...rule,
    classification: { ...rule.classification, economicType: 'EXPENSE', policy },
  });
  for (const points of [
    ['5000', '4999'],
    ['5000', '5001'],
    ['0', '0'],
  ])
    expect(
      rulePayloadSchema.safeParse(withPolicy({ mode: 'CUSTOM_PERCENT', points })).success,
    ).toBe(false);
  expect(
    rulePayloadSchema.safeParse(withPolicy({ mode: 'CUSTOM_PERCENT', points: ['10000', '0'] }))
      .success,
  ).toBe(true);
  expect(
    rulePayloadSchema.safeParse(withPolicy({ mode: 'CUSTOM_AMOUNT', amounts: ['0', '0'] })).success,
  ).toBe(false);
  expect(
    rulePayloadSchema.safeParse(
      withPolicy({ mode: 'CUSTOM_AMOUNT', amounts: ['999999999999999', '1'] }),
    ).success,
  ).toBe(false);
  expect(
    rulePayloadSchema.safeParse(withPolicy({ mode: 'CUSTOM_AMOUNT', amounts: ['100', '200'] }))
      .success,
  ).toBe(true);
});
