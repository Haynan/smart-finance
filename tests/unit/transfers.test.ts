import { expect, test } from 'vitest';
import {
  transferPayloadSchema,
  transferSearchSchema,
  validateTransferPreview,
  validateTransferReversal,
} from '@/domain/transfers';
import {
  outgoingLeg,
  incomingLeg,
  transferId,
  transferOutId,
  transferInId,
  transferMemberA,
  transferMemberB,
  transferPayload,
  transferPreview,
  transferReversalPreview,
} from '../fixtures/transfers';

test('uma ponta permite pendência; IDs distintos e papéis do casal devem ser explícitos', () => {
  expect(transferPayloadSchema.safeParse(transferPayload).success).toBe(true);
  expect(transferPayloadSchema.safeParse({ ...transferPayload, incoming: null }).success).toBe(
    true,
  );
  expect(transferPayloadSchema.safeParse({ ...transferPayload, outgoing: null }).success).toBe(
    true,
  );
  expect(
    transferPayloadSchema.safeParse({ ...transferPayload, outgoing: null, incoming: null }).success,
  ).toBe(false);
  expect(
    transferPayloadSchema.safeParse({ ...transferPayload, incoming: transferPayload.outgoing })
      .success,
  ).toBe(false);
  expect(
    transferPayloadSchema.safeParse({ ...transferPayload, kind: 'COUPLE_SETTLEMENT' }).success,
  ).toBe(false);
  expect(
    transferPayloadSchema.safeParse({
      ...transferPayload,
      kind: 'COUPLE_SETTLEMENT',
      fromMemberId: transferMemberA,
      toMemberId: transferMemberB,
    }).success,
  ).toBe(true);
  expect(
    transferPayloadSchema.safeParse({ ...transferPayload, fromMemberId: transferMemberA }).success,
  ).toBe(false);
});

test('prévia preserva duas datas e caixa nominal, sem inventar renda/consumo ou contraparte', () => {
  expect(validateTransferPreview(transferPayload, transferPreview)).toEqual(transferPreview);
  const partial = { ...transferPayload, incoming: null };
  expect(
    validateTransferPreview(partial, {
      ...transferPreview,
      incoming: null,
      state: 'PENDING_COUNTERPART',
      cashEffects: [transferPreview.cashEffects[0]],
      warnings: ['COUNTERPART_PENDING'],
    }),
  ).toMatchObject({ incoming: null });
  expect(() =>
    validateTransferPreview(transferPayload, { ...transferPreview, cents: '10000' }),
  ).toThrow();
  expect(() =>
    validateTransferPreview(transferPayload, {
      ...transferPreview,
      incoming: { ...incomingLeg, version: 2 },
    }),
  ).toThrow();
  expect(() =>
    validateTransferPreview(transferPayload, { ...transferPreview, incomeDelta: '10001' }),
  ).toThrow();
  expect(() =>
    validateTransferPreview(transferPayload, {
      ...transferPreview,
      outgoing: { ...outgoingLeg, direction: 'IN' },
    }),
  ).toThrow();
  expect(() =>
    validateTransferPreview(transferPayload, {
      ...transferPreview,
      incoming: { ...incomingLeg, accountId: outgoingLeg.accountId },
    }),
  ).toThrow();
});

test.each(['needsReview', 'hasObligation', 'hasPayment', 'periodClosed'])(
  'impedimento %s não é ocultado por uma prévia aprovadora',
  (flag) => {
    expect(() =>
      validateTransferPreview(transferPayload, {
        ...transferPreview,
        outgoing: { ...outgoingLeg, [flag]: true },
      }),
    ).toThrow();
  },
);

test('origem desfeita, ponta reutilizada e classificação financeira incompatível bloqueiam vínculo', () => {
  for (const change of [
    { importUndoneAt: '2026-11-10T00:00:00Z' },
    { activeTransferId: transferId },
    { economicType: 'EXPENSE', reviewState: 'CONFIRMED' },
  ])
    expect(() =>
      validateTransferPreview(transferPayload, {
        ...transferPreview,
        outgoing: { ...outgoingLeg, ...change },
      }),
    ).toThrow();
  expect(
    validateTransferPreview(
      { ...transferPayload, id: transferId },
      {
        ...transferPreview,
        id: transferId,
        version: 1,
        outgoing: { ...outgoingLeg, activeTransferId: transferId },
      },
    ),
  ).toMatchObject({ id: transferId, version: 1 });
});

test('cartão não aparece no caixa; acerto declara membros e não usa nomes como finalidade', () => {
  const card = {
    ...transferPreview,
    kind: 'CARD_PAYMENT',
    incoming: { ...incomingLeg, accountType: 'CREDIT_CARD' },
    cashEffects: [transferPreview.cashEffects[0]],
    warnings: ['CARD_SETTLEMENT_PENDING'],
  };
  expect(validateTransferPreview({ ...transferPayload, kind: 'CARD_PAYMENT' }, card)).toEqual(card);
  expect(() =>
    validateTransferPreview(
      { ...transferPayload, kind: 'CARD_PAYMENT' },
      { ...card, incoming: incomingLeg },
    ),
  ).toThrow();
  const couple = {
    ...transferPreview,
    kind: 'COUPLE_SETTLEMENT',
    fromMemberId: transferMemberB,
    toMemberId: transferMemberA,
    warnings: ['COUPLE_SETTLEMENT_PENDING', 'DECLARED_MEMBERS'],
  };
  expect(
    validateTransferPreview(
      {
        ...transferPayload,
        kind: 'COUPLE_SETTLEMENT',
        fromMemberId: transferMemberB,
        toMemberId: transferMemberA,
      },
      couple,
    ),
  ).toEqual(couple);
});

test('US-10-02 permite documentar a entrada nova de um reembolso com saída fechada', () => {
  const payload = {
    ...transferPayload,
    id: transferId,
    kind: 'COUPLE_SETTLEMENT',
    fromMemberId: transferMemberB,
    toMemberId: transferMemberA,
  };
  const matched = {
    ...transferPreview,
    id: transferId,
    version: 1,
    kind: payload.kind,
    fromMemberId: payload.fromMemberId,
    toMemberId: payload.toMemberId,
    outgoing: {
      ...outgoingLeg,
      economicType: 'COUPLE_SETTLEMENT',
      activeTransferId: transferId,
      periodClosed: true,
    },
    warnings: ['COUPLE_SETTLEMENT_PENDING', 'DECLARED_MEMBERS'],
  };
  expect(validateTransferPreview(payload, matched)).toEqual(matched);
  expect(() =>
    validateTransferPreview(payload, {
      ...matched,
      incoming: { ...matched.incoming, periodClosed: true },
    }),
  ).toThrow();
});

test('conjunta/patrimonial e estado bancário pendente recebem aviso sem assumir pagador', () => {
  const preview = {
    ...transferPreview,
    outgoing: { ...outgoingLeg, ownership: 'JOINT', ownerId: null, status: 'PENDING' },
    cashEffects: [
      { ...transferPreview.cashEffects[0], status: 'PENDING' },
      transferPreview.cashEffects[1],
    ],
    warnings: ['BANK_PENDING', 'PATRIMONIAL_FAMILY'],
  };
  expect(validateTransferPreview(transferPayload, preview)).toEqual(preview);
  expect(() => validateTransferPreview(transferPayload, { ...preview, warnings: [] })).toThrow();
});

test('reversão valida ID/versão e mantém original e classificação; não cria estorno de dinheiro', () => {
  expect(validateTransferReversal({ id: transferId, version: 1 }, transferReversalPreview)).toEqual(
    transferReversalPreview,
  );
  expect(() =>
    validateTransferReversal({ id: transferId, version: 2 }, transferReversalPreview),
  ).toThrow();
  expect(() =>
    validateTransferReversal({ id: transferOutId, version: 1 }, transferReversalPreview),
  ).toThrow();
});

test('origem ou caixa desconhecido continuam recusados em prévias de mutação', () => {
  for (const cents of [null, '0']) {
    expect(() =>
      validateTransferPreview(transferPayload, {
        ...transferPreview,
        outgoing: { ...outgoingLeg, cents },
      }),
    ).toThrow();
    expect(() =>
      validateTransferReversal(
        { id: transferId, version: 1 },
        { ...transferReversalPreview, outgoing: { ...outgoingLeg, cents } },
      ),
    ).toThrow();
    expect(() =>
      validateTransferPreview(transferPayload, {
        ...transferPreview,
        cashEffects: [
          { ...transferPreview.cashEffects[0], centsSigned: cents },
          transferPreview.cashEffects[1],
        ],
      }),
    ).toThrow();
  }
});

test('busca de contraparte é paginada, sem mês obrigatório e com filtros validados', () => {
  expect(
    transferSearchSchema.safeParse({
      sourceId: transferOutId,
      kind: 'OWN_TRANSFER',
      search: '',
      accountId: null,
      period: null,
      page: 1,
    }).success,
  ).toBe(true);
  expect(
    transferSearchSchema.safeParse({
      sourceId: transferInId,
      kind: 'OWN_TRANSFER',
      search: '',
      accountId: null,
      period: '2026-12-01',
      page: 2,
    }).success,
  ).toBe(true);
  expect(
    transferSearchSchema.safeParse({
      sourceId: transferOutId,
      kind: 'OWN_TRANSFER',
      search: '',
      accountId: null,
      period: null,
      page: 0,
    }).success,
  ).toBe(false);
});
