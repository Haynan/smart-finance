import { expect, test } from 'vitest';
import { cashLoanPayloadSchema, cashLoanPreviewSchema } from '@/domain/cash-loans';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const payload = {
  description: 'Empréstimo sintético',
  creditor: { kind: 'NEW', name: 'Credor sintético' },
  contractDate: '2055-01-20',
  principalCents: '1003',
  chargesCents: '7',
  totalToRepayCents: '1000',
  forgiveness: { cents: '10', reason: 'Desconto manual sintético' },
  responsibility: { mode: 'CUSTOM_PERCENT', points: ['7000', '3000'] },
  firstDueDate: '2055-01-31',
  installmentCount: 2,
  receipt: { kind: 'NEW', transactionId: id(1), transactionVersion: 3, confirmCash: false },
};
const opening = {
  ...payload,
  principalCents: null,
  chargesCents: null,
  totalToRepayCents: null,
  forgiveness: null,
  receipt: {
    kind: 'OPENING',
    asOfDate: '2055-01-28',
    balanceCents: '1000',
    remainingPrincipalCents: null,
    remainingChargesCents: null,
    priorPaidCount: 2,
    priorPaidCents: '400',
  },
};
const preview = {
  payload,
  receipt: {
    id: id(1),
    version: 3,
    accountId: id(2),
    accountName: 'Banco sintético',
    receivedOn: '2055-01-21',
    previousEconomicType: 'UNCLASSIFIED',
  },
  outstandingCents: '1000',
  composition: 'COMPLETE',
  firstDueDate: '2055-01-31',
  lastDueDate: '2055-02-28',
  approval: { members: [id(4), id(5)], shares: ['700', '300'], incomeBasis: null },
  installments: [
    {
      sequence: 1,
      period: '2055-01-01',
      dueDate: '2055-01-31',
      totalCents: '500',
      shares: ['350', '150'],
      components: [
        { kind: 'PRINCIPAL', signedCents: '501', shares: ['351', '150'] },
        { kind: 'CHARGE', signedCents: '4', shares: ['3', '1'] },
        { kind: 'FORGIVENESS', signedCents: '-5', shares: ['-4', '-1'] },
      ],
    },
    {
      sequence: 2,
      period: '2055-02-01',
      dueDate: '2055-02-28',
      totalCents: '500',
      shares: ['350', '150'],
      components: [
        { kind: 'PRINCIPAL', signedCents: '502', shares: ['351', '151'] },
        { kind: 'CHARGE', signedCents: '3', shares: ['2', '1'] },
        { kind: 'FORGIVENESS', signedCents: '-5', shares: ['-3', '-2'] },
      ],
    },
  ],
  warnings: [],
};

test('exige prova escolhida e desconto explícito para devolver menos que o principal', () => {
  expect(cashLoanPayloadSchema.parse(payload)).toEqual(payload);
  for (const invalid of [
    { ...payload, forgiveness: null },
    { ...payload, principalCents: '10.03' },
    { ...payload, totalToRepayCents: '1001' },
    { ...payload, installmentCount: 0 },
    { ...payload, installmentCount: 361 },
    { ...payload, receipt: { ...payload.receipt, transactionVersion: 0 } },
    { ...opening, principalCents: '1003', totalToRepayCents: '1000' },
  ]) {
    expect(cashLoanPayloadSchema.safeParse(invalid).success).toBe(false);
  }
});

test('conserva total líquido, componentes, rateio e âncora do último vencimento', () => {
  expect(cashLoanPreviewSchema.parse(preview)).toEqual(preview);
  for (const invalid of [
    { ...preview, lastDueDate: '2055-03-01' },
    { ...preview, outstandingCents: '1001' },
    { ...preview, approval: { ...preview.approval, shares: ['701', '299'] } },
    {
      ...preview,
      installments: [
        { ...preview.installments[0], shares: ['351', '149'] },
        preview.installments[1],
      ],
    },
  ]) {
    expect(cashLoanPreviewSchema.safeParse(invalid).success).toBe(false);
  }
});

test('não troca centavos entre parcelas mesmo que o rateio total continue igual', () => {
  const swapped = {
    ...preview,
    installments: preview.installments.map((row, index) => {
      const shift = index === 0 ? 1n : -1n;
      const [base, ...others] = row.components;
      return {
        ...row,
        shares: [String(350n + shift), String(150n - shift)],
        components: [
          {
            ...base,
            shares: [
              String(BigInt(base.shares[0]) + shift),
              String(BigInt(base.shares[1]) - shift),
            ],
          },
          ...others,
        ],
      };
    }),
  };
  expect(cashLoanPreviewSchema.safeParse(swapped).success).toBe(false);
});

test('saldo anterior sem composição conserva histórico informado e agenda só o remanescente', () => {
  expect(cashLoanPayloadSchema.parse(opening)).toEqual(opening);
  const historical = {
    ...preview,
    payload: opening,
    receipt: null,
    composition: 'PENDING',
    installments: preview.installments.map((row) => ({
      ...row,
      components: [
        { kind: 'UNDECOMPOSED_BALANCE', signedCents: row.totalCents, shares: row.shares },
      ],
    })),
    warnings: ['UNDECOMPOSED_BALANCE'],
  };
  expect(cashLoanPreviewSchema.parse(historical)).toEqual(historical);
  expect(cashLoanPreviewSchema.safeParse({ ...historical, receipt: preview.receipt }).success).toBe(
    false,
  );
});

test('CT-55: saldo anterior conhecido desconta o que já foi pago no acordo informado', () => {
  const known = {
    ...opening,
    principalCents: '240000',
    chargesCents: '0',
    totalToRepayCents: '240000',
    receipt: { ...opening.receipt, balanceCents: '160000', priorPaidCents: '80000' },
  };
  expect(cashLoanPayloadSchema.safeParse(known).success).toBe(true);
  for (const receipt of [
    { ...known.receipt, balanceCents: '240000' },
    { ...known.receipt, balanceCents: '240001', priorPaidCents: null },
  ])
    expect(cashLoanPayloadSchema.safeParse({ ...known, receipt }).success).toBe(false);
});
