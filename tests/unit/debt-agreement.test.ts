import { expect, test } from 'vitest';
import { debtAgreementPayloadSchema, debtAgreementPreviewSchema } from '@/domain/debt-agreement';

const id = (n: number) => '2d000000-0000-4000-8000-' + String(n).padStart(12, '0');
const payload = {
  action: 'RENEGOTIATE',
  debtId: id(1),
  debtVersion: 1,
  adjustmentDate: '2055-04-16',
  firstDueDate: '2055-05-31',
  installmentCount: 4,
  chargesCents: '0',
  discountCents: '0',
};
const replaced = Array.from({ length: 4 }, (_, index) => ({
  obligationId: id(index + 20),
  version: 1,
  dueDate: '2055-0' + (index + 4) + '-10',
  paidCents: '0',
  openCents: '40000',
  shares: ['28000', '12000'],
}));
const preview = {
  payload,
  kind: 'THIRD_PARTY_CARD',
  description: 'Acordo sintético',
  members: [id(2), id(3)],
  paidCents: '80000',
  previousOpenCents: '160000',
  nextOpenCents: '160000',
  previousShares: ['112000', '48000'],
  nextShares: ['112000', '48000'],
  replaced,
  installments: ['2055-05-31', '2055-06-30', '2055-07-31', '2055-08-31'].map((dueDate, index) => ({
    sequence: index + 7,
    period: dueDate.slice(0, 7) + '-01',
    dueDate,
    totalCents: '40000',
    shares: ['28000', '12000'],
    components: [{ kind: 'TRANSFERRED_BALANCE', signedCents: '40000', shares: ['28000', '12000'] }],
  })),
};

test('CT-33: renegociar move apenas o saldo em aberto e conserva a data âncora', () => {
  expect(debtAgreementPreviewSchema.parse(preview)).toEqual(preview);
  for (const invalid of [
    { ...preview, nextOpenCents: '240000' },
    { ...preview, replaced: [replaced[0], ...replaced.slice(0, 3)] },
    { ...preview, installments: preview.installments.slice(0, 3) },
    { ...preview, previousShares: ['111999', '48001'] },
  ])
    expect(debtAgreementPreviewSchema.safeParse(invalid).success).toBe(false);
});

test('perdão e cancelamento são decisões explícitas que encerram sem novo calendário', () => {
  const base = { debtId: id(1), debtVersion: 1, adjustmentDate: '2055-04-16' };
  for (const action of ['FORGIVE', 'CANCEL']) {
    const closed = {
      ...preview,
      payload: { ...base, action },
      nextOpenCents: '0',
      nextShares: ['0', '0'],
      installments: [],
    };
    expect(debtAgreementPreviewSchema.parse(closed)).toEqual(closed);
    expect(
      debtAgreementPreviewSchema.safeParse({ ...closed, installments: preview.installments })
        .success,
    ).toBe(false);
  }
  expect(debtAgreementPayloadSchema.safeParse({ ...payload, action: 'FORGIVE' }).success).toBe(
    false,
  );
  expect(
    debtAgreementPreviewSchema.safeParse({
      ...preview,
      payload: { ...payload, discountCents: '160000' },
      nextOpenCents: '0',
      nextShares: ['0', '0'],
      installments: [],
    }).success,
  ).toBe(false);
});

test('acréscimo e desconto aprovados fecham cada componente e o saldo novo', () => {
  const modified = {
    ...preview,
    payload: { ...payload, chargesCents: '4000', discountCents: '2000' },
    nextOpenCents: '162000',
    nextShares: ['113400', '48600'],
    installments: preview.installments.map((row) => ({
      ...row,
      totalCents: '40500',
      shares: ['28350', '12150'],
      components: [
        ...row.components,
        { kind: 'CHARGE', signedCents: '1000', shares: ['700', '300'] },
        { kind: 'FORGIVENESS', signedCents: '-500', shares: ['-350', '-150'] },
      ],
    })),
  };
  expect(debtAgreementPreviewSchema.parse(modified)).toEqual(modified);
  expect(
    debtAgreementPreviewSchema.safeParse({
      ...modified,
      installments: modified.installments.map((row) => ({
        ...row,
        components: row.components.slice(0, 2),
      })),
    }).success,
  ).toBe(false);
});
