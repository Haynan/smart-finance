import { expect, it } from 'vitest';
import { financialCategoryPageSchema, financialReportSchema } from '@/domain/financial-report';
import { financialReportFixture as example, reportCategoryId } from '../fixtures/financial-report';

it('E03 valida o previsto, o pago, o que falta e os custos exatos em bases próprias', () => {
  expect(financialReportSchema.parse(example)).toEqual(example);
  expect(
    financialReportSchema.safeParse({
      ...example,
      report: {
        ...example.report,
        competence: { ...example.report.competence, paidCents: 339_500 },
      },
    }).success,
  ).toBe(false);
});

it('só calcula comprometimento com renda confirmada positiva e conserva o caixa', () => {
  for (const bad of [
    { income: { ...example.report.income, committedBasisPoints: '0' } },
    { cash: { ...example.report.cash, netCents: '60501' } },
    { punctuality: { onTime: 4, eligible: 3 } },
  ]) {
    expect(
      financialReportSchema.safeParse({ ...example, report: { ...example.report, ...bad } })
        .success,
    ).toBe(false);
  }
  const income = {
    status: 'CONFIRMED',
    sourcePeriod: example.period,
    consideredCents: '1000000',
    confirmedCents: '1000000',
    committedBasisPoints: '175',
  };
  expect(
    financialReportSchema.safeParse({
      ...example,
      report: {
        ...example.report,
        income,
        projection: { ...example.report.projection, committedBasisPoints: '175' },
      },
    }).success,
  ).toBe(true);
});

it('fechamento legado fica indisponível, com paginação vazia', () => {
  expect(
    financialReportSchema.safeParse({
      ...example,
      basis: 'LEGACY',
      report: null,
      categories: { ...example.categories, rows: [], total: 0 },
    }).success,
  ).toBe(true);
  expect(
    financialReportSchema.safeParse({ ...example, basis: 'CLOSED', report: null }).success,
  ).toBe(false);
});

it('detalhe de categoria conserva estorno negativo e histórico fechado', () => {
  const details = {
    period: example.period,
    id: reportCategoryId,
    name: 'Moradia',
    basis: 'CLOSED',
    total: 1,
    page: 1,
    pageSize: 20,
    rows: [
      {
        id: reportCategoryId,
        kind: 'CARD_REFUND',
        description: 'Estorno sintético',
        date: '2044-03-15',
        cents: '-500',
      },
    ],
  };
  expect(financialCategoryPageSchema.parse(details)).toEqual(details);
  expect(financialCategoryPageSchema.safeParse({ ...details, total: 0 }).success).toBe(false);
});
