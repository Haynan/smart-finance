import { expect, test } from 'vitest';
import {
  candidatesSchema,
  evidencePayloadSchema,
  evidencePreviewSchema,
  reconciliationTargetsSchema,
} from '@/domain/payment-match';

const obligationId = 'a1000000-0000-4000-8000-000000000131';
const commitmentId = 'a1000000-0000-4000-8000-000000000132';
const transactionId = 'a1000000-0000-4000-8000-000000000133';
const accountId = 'a1000000-0000-4000-8000-000000000134';
const obligation = {
  id: obligationId,
  commitmentId,
  version: 3,
  description: 'Manutenção sintética',
  dueDate: '2050-06-15',
  openCents: '40000',
  expectedAccountId: null,
  reported: null,
  status: 'OPEN',
};
const candidate = {
  id: transactionId,
  version: 7,
  date: '2050-06-17',
  description: 'Manutenção sintética',
  accountId,
  accountName: 'Conta sintética B',
  cents: '41000',
  availableCents: '41000',
  score: 80,
  factors: [
    { kind: 'REFERENCE', points: 40 },
    { kind: 'BENEFICIARY', points: 30 },
    { kind: 'DATE_NEAR', points: 10 },
  ],
  dateDistance: 2,
  amountDistance: '1000',
  tied: true,
  evidenceKinds: ['REFERENCE', 'BENEFICIARY'],
  blockedReason: null,
};
const initial = {
  obligation,
  mode: 'INITIAL',
  page: 1,
  pageSize: 5,
  total: 2,
  rows: [candidate, { ...candidate, id: accountId }],
};
const evidence = {
  obligationId,
  obligationVersion: 3,
  transactionId,
  transactionVersion: 7,
  kind: 'BENEFICIARY',
};

test('preserva centavos, diferença, empate e versões de movimentos distintos', () => {
  expect(candidatesSchema.parse(initial)).toEqual(initial);
  expect(
    candidatesSchema.safeParse({ ...initial, rows: [{ ...candidate, cents: 41000 }] }).success,
  ).toBe(false);
  expect(
    candidatesSchema.safeParse({ ...initial, rows: [{ ...candidate, availableCents: '41001' }] })
      .success,
  ).toBe(false);
});

test('recusa sugestões fora do escopo e mantém agendamento explicitamente bloqueado na busca', () => {
  const pending = {
    ...candidate,
    blockedReason: 'NOT_POSTED',
    evidenceKinds: [],
    factors: [],
    score: 0,
    tied: false,
  };
  expect(candidatesSchema.safeParse({ ...initial, rows: [pending] }).success).toBe(false);
  expect(
    candidatesSchema.safeParse({ ...initial, rows: [{ ...candidate, score: 20 }] }).success,
  ).toBe(false);
  expect(
    candidatesSchema.parse({ ...initial, mode: 'EXPANDED', pageSize: 20, rows: [pending] }).rows[0]
      ?.blockedReason,
  ).toBe('NOT_POSTED');
});

test('conserva informe de pagamento separado de saldo parcial', () => {
  const reported = { paidOn: '2050-06-16', cents: '41000', version: 2 };
  const row = { ...obligation, status: 'PARTIAL', reported };
  const queue = { page: 1, pageSize: 20, total: 1, rows: [row] };
  expect(reconciliationTargetsSchema.parse(queue)).toEqual(queue);
  expect(
    reconciliationTargetsSchema.safeParse({ ...queue, rows: [{ ...row, openCents: '0' }] }).success,
  ).toBe(false);
});

test('aceita apenas evidência selecionada com as duas versões conferidas', () => {
  expect(evidencePayloadSchema.parse(evidence)).toEqual(evidence);
  expect(evidencePayloadSchema.safeParse({ ...evidence, transactionVersion: 0 }).success).toBe(
    false,
  );
  expect(evidencePayloadSchema.safeParse({ ...evidence, proof: 'nome informado' }).success).toBe(
    false,
  );
  const preview = {
    payload: evidence,
    commitmentId,
    evidenceVersion: 0,
    proofLabel: 'Beneficiário',
    proofStamp: 'a'.repeat(64),
  };
  expect(evidencePreviewSchema.parse(preview)).toEqual(preview);
  expect(evidencePreviewSchema.safeParse({ ...preview, proofStamp: 'identificador' }).success).toBe(
    false,
  );
});

test('mantém as contribuições da origem de um excedente e valida o total congelado', () => {
  const residual = {
    ...candidate,
    availableCents: '10000',
    lockedContributions: ['41000', '0'],
  };
  const response = {
    ...initial,
    mode: 'EXPANDED',
    pageSize: 20,
    total: 1,
    rows: [residual],
  };
  expect(candidatesSchema.parse(response)).toEqual(response);
  expect(
    candidatesSchema.safeParse({
      ...response,
      rows: [{ ...residual, lockedContributions: ['10000', '0'] }],
    }).success,
  ).toBe(false);
  expect(
    candidatesSchema.safeParse({
      ...response,
      rows: [{ ...residual, lockedContributions: ['inválido', '0'] }],
    }).success,
  ).toBe(false);
});

test('reversão integral devolve todo o valor sem liberar a edição dos aportes aprovados', () => {
  const restored = {
    ...initial,
    mode: 'EXPANDED',
    pageSize: 20,
    total: 1,
    rows: [{ ...candidate, lockedContributions: ['41000', '0'] }],
  };
  expect(candidatesSchema.parse(restored)).toEqual(restored);
});

test('pagamento em espécie aparece com confirmação explícita no alvo de dívida', () => {
  const cash = {
    ...candidate,
    accountType: 'CASH',
    requiresCashConfirmation: true,
  };
  const payable = {
    ...initial,
    obligation: { ...obligation, targetKind: 'THIRD_PARTY_CARD' },
    mode: 'EXPANDED',
    pageSize: 20,
    total: 1,
    rows: [cash],
  };
  expect(candidatesSchema.parse(payable)).toEqual(payable);
  expect(
    candidatesSchema.safeParse({
      ...payable,
      rows: [{ ...cash, accountType: undefined }],
    }).success,
  ).toBe(false);
});

test('origem de devolução mantém o escopo de parcelas elegíveis informado pelo banco', () => {
  const scoped = {
    ...initial,
    obligation: { ...obligation, targetKind: 'CASH_LOAN' },
    rows: [{ ...candidate, debtOnly: true }],
  };
  expect(candidatesSchema.parse(scoped)).toEqual(scoped);
  expect(candidatesSchema.safeParse({ ...scoped, obligation }).success).toBe(false);
});
