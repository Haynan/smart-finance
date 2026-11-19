import { expect, test } from 'vitest';
import {
  thirdPartyCardPayloadSchema,
  thirdPartyCardPreviewSchema,
} from '@/domain/third-party-card';

const id = (n: number) => '2c000000-0000-4000-8000-' + String(n).padStart(12, '0');
const payload = {
  description: 'Compra sintética no cartão de terceiro',
  creditor: { kind: 'NEW', name: 'Titular sintético' },
  categoryId: id(1),
  acquiredOn: '2026-11-19',
  acquisitionCents: '240000',
  chargesCents: '0',
  responsibility: { mode: 'CUSTOM_PERCENT', points: ['7000', '3000'] },
  acquisition: { firstDueDate: '2026-12-10', installmentCount: 6 },
  repayment: { firstDueDate: '2026-12-10', installmentCount: 3 },
};
const dates = ['2026-12-10', '2027-01-10', '2027-02-10', '2027-03-10', '2027-04-10', '2027-05-10'];

function plan(dates: string[], cents: string, shares: [string, string]) {
  return {
    totalCents: '240000',
    firstDueDate: dates[0],
    lastDueDate: dates.at(-1),
    shares: ['168000', '72000'],
    installments: dates.map((dueDate, index) => ({
      sequence: index + 1,
      period: dueDate.slice(0, 7) + '-01',
      dueDate,
      cents,
      shares,
      chargeCents: '0',
    })),
  };
}
const equalSchedule = plan(dates, '40000', ['28000', '12000']);
const independent = {
  payload,
  members: [id(2), id(3)],
  incomeBasis: null,
  acquisition: equalSchedule,
  repayment: plan(dates.slice(0, 3), '80000', ['56000', '24000']),
};

test('E04: calendários iguais preservam seis parcelas de 400 e rateio 280/120', () => {
  const equal = {
    ...independent,
    payload: { ...payload, repayment: payload.acquisition },
    repayment: equalSchedule,
  };
  expect(thirdPartyCardPreviewSchema.parse(equal)).toEqual(equal);
  expect(
    thirdPartyCardPayloadSchema.safeParse({
      ...payload,
      acquisition: { ...payload.acquisition, installmentCount: 361 },
    }).success,
  ).toBe(false);
});

test('E05: seis compras e três reembolsos são o mesmo principal em duas visões', () => {
  expect(thirdPartyCardPreviewSchema.parse(independent)).toEqual(independent);
  const { repayment } = independent;
  for (const invalid of [
    { ...independent, repayment: { ...repayment, totalCents: '480000' } },
    { ...independent, repayment: { ...repayment, lastDueDate: '2027-05-10' } },
    { ...independent, repayment: { ...repayment, installments: equalSchedule.installments } },
    { ...independent, acquisition: { ...equalSchedule, shares: ['167999', '72001'] } },
  ])
    expect(thirdPartyCardPreviewSchema.safeParse(invalid).success).toBe(false);
});

test('encargo informado pertence ao reembolso e preserva os centavos do principal adquirido', () => {
  const fee = {
    ...independent,
    payload: { ...payload, chargesCents: '300' },
    repayment: {
      ...independent.repayment,
      totalCents: '240300',
      shares: ['168210', '72090'],
      installments: independent.repayment.installments.map((item) => ({
        ...item,
        cents: '80100',
        shares: ['56070', '24030'],
        chargeCents: '100',
      })),
    },
  };
  expect(thirdPartyCardPreviewSchema.safeParse(fee).success).toBe(true);
  expect(
    thirdPartyCardPreviewSchema.safeParse({
      ...fee,
      acquisition: {
        ...fee.acquisition,
        installments: fee.acquisition.installments.map((item) => ({ ...item, chargeCents: '50' })),
      },
    }).success,
  ).toBe(false);
});
