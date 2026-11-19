import { expect, it } from 'vitest';
import {
  monthlySettlementSchema,
  settlementEventSchema,
  settlementLinesSchemas,
} from '@/domain/monthly-settlement';

const memberA = '11111111-1111-4111-8111-111111111111';
const memberB = '22222222-2222-4222-8222-222222222222';
const eventId = '33333333-3333-4333-8333-333333333333';
const originalId = '44444444-4444-4444-8444-444444444444';
const paymentId = '55555555-5555-4555-8555-555555555555';

const monthly = {
  period: '2041-03-01',
  members: [memberA, memberB],
  previousCredit: ['7000', '-7000'],
  confirmed: {
    paid: ['130000', '30000'],
    contributions: ['130000', '30000'],
    responsibility: ['87000', '73000'],
    advance: ['43000', '-43000'],
    opening: ['0', '0'],
    reimbursed: ['0', '0'],
    periodCredit: ['43000', '-43000'],
    endingCredit: ['50000', '-50000'],
  },
  forecast: {
    approvedDue: ['7500', '7500'],
    projectedDue: ['0', '0'],
    externalOpenCents: '160000',
    unknownCount: 1,
  },
  provisional: { credits: ['1000', '-1000'], count: 1 },
  pending: {
    unclassified: 2,
    funding: 1,
    differences: 0,
    reported: 1,
    cardCents: '900',
    bankCents: '10000',
    reimbursements: 0,
    reimbursementCents: '0',
  },
};

it('US-10-01 preserva os R$ 430 do E01 e conserva a abertura em saldo anterior', () => {
  expect(monthlySettlementSchema.parse(monthly)).toEqual(monthly);
  expect(
    monthlySettlementSchema.safeParse({
      ...monthly,
      confirmed: { ...monthly.confirmed, endingCredit: ['211000', '-211000'] },
    }).success,
  ).toBe(false);
  expect(
    monthlySettlementSchema.safeParse({
      ...monthly,
      confirmed: { ...monthly.confirmed, contributions: ['140000', '20000'] },
    }).success,
  ).toBe(false);
});

it('recusa centavos como número, saldo não bilateral e integrantes iguais', () => {
  expect(
    monthlySettlementSchema.safeParse({ ...monthly, previousCredit: [7_000, -7_000] }).success,
  ).toBe(false);
  expect(
    monthlySettlementSchema.safeParse({
      ...monthly,
      provisional: { ...monthly.provisional, credits: ['1000', '-999'] },
    }).success,
  ).toBe(false);
  expect(
    monthlySettlementSchema.safeParse({ ...monthly, members: [memberA, memberA] }).success,
  ).toBe(false);
  expect(
    monthlySettlementSchema.safeParse({ ...monthly, previousCredit: ['000', '-7'] }).success,
  ).toBe(false);
});

it('a origem de um estorno distingue a data física e a contábil e exige o lançamento original', () => {
  const reverse = {
    id: eventId,
    kind: 'PAYMENT_REVERSE',
    description: 'Supermercado sintético',
    postingDate: '2041-04-12',
    paidOn: '2041-03-15',
    referenceId: paymentId,
    version: 2,
    reversesId: originalId,
    paid: ['-100000', '0'],
    contributions: ['-100000', '0'],
    responsibility: ['-70000', '-30000'],
    credits: ['-30000', '30000'],
  };
  const page = { page: 1, pageSize: 20, total: 1, rows: [reverse] };
  expect(settlementLinesSchemas.CONFIRMED.parse(page)).toEqual(page);
  expect(
    settlementLinesSchemas.CONFIRMED.safeParse({
      ...page,
      rows: [{ ...reverse, reversesId: null }],
    }).success,
  ).toBe(false);
  expect(settlementLinesSchemas.CONFIRMED.safeParse({ ...page, total: 0 }).success).toBe(false);
  const event = { members: [memberA, memberB], line: reverse };
  expect(settlementEventSchema.parse(event)).toEqual(event);
  expect(settlementEventSchema.safeParse({ ...event, members: [memberA, memberA] }).success).toBe(
    false,
  );
});

it('uma previsão com cota conhecida precisa fechar seu total e a desconhecida fica sem valor', () => {
  const plan = {
    id: eventId,
    commitmentId: paymentId,
    kind: 'CARD_PURCHASE',
    description: 'Compra sintética ainda aberta',
    period: '2041-03-01',
    dueDate: '2041-03-31',
    status: 'APPROVED',
    dueCents: '15000',
    shares: ['7500', '7500'],
  };
  const page = { page: 1, pageSize: 20, total: 1, rows: [plan] };
  expect(settlementLinesSchemas.FORECAST.parse(page)).toEqual(page);
  expect(
    settlementLinesSchemas.FORECAST.safeParse({ ...page, rows: [{ ...plan, dueCents: '15001' }] })
      .success,
  ).toBe(false);
  expect(
    settlementLinesSchemas.FORECAST.safeParse({
      ...page,
      rows: [{ ...plan, status: 'UNKNOWN', dueCents: null, shares: null }],
    }).success,
  ).toBe(true);
  expect(
    settlementLinesSchemas.FORECAST.safeParse({
      ...page,
      rows: [
        { ...plan, kind: 'RECURRENCE', status: 'UNKNOWN', shares: null, occurrenceId: eventId },
      ],
    }).success,
  ).toBe(true);
});

it('US-10-02 baixa o crédito pelo reembolso e preserva o excedente separadamente', () => {
  const withReimbursement = {
    ...monthly,
    confirmed: {
      ...monthly.confirmed,
      reimbursed: ['-50000', '50000'],
      periodCredit: ['-7000', '7000'],
      endingCredit: ['0', '0'],
    },
    pending: { ...monthly.pending, reimbursements: 1, reimbursementCents: '3500' },
  };
  expect(monthlySettlementSchema.parse(withReimbursement)).toEqual(withReimbursement);
  expect(
    monthlySettlementSchema.safeParse({
      ...withReimbursement,
      pending: { ...withReimbursement.pending, reimbursementCents: '-3500' },
    }).success,
  ).toBe(false);
});

it('US-10-02 mantém a origem bilateral do reembolso sem fabricar contribuições', () => {
  const reverse = {
    id: eventId,
    kind: 'REIMBURSEMENT_REVERSE',
    description: 'Reembolso sintético',
    postingDate: '2041-04-12',
    paidOn: '2041-03-15',
    referenceId: paymentId,
    version: 2,
    reversesId: originalId,
    paid: ['0', '0'],
    contributions: ['0', '0'],
    responsibility: ['0', '0'],
    credits: ['43000', '-43000'],
  };
  const event = { members: [memberA, memberB], line: reverse };
  expect(settlementEventSchema.parse(event)).toEqual(event);
  expect(
    settlementEventSchema.safeParse({
      ...event,
      line: { ...reverse, paid: ['43000', '0'] },
    }).success,
  ).toBe(false);
});
