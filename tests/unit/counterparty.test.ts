import { expect, test, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import {
  parseCounterpartyDocument,
  transientTransactionSchema,
  fingerprintCounterparties,
} from '@/server/pluggy/counterparty';
import { normalizeTransaction } from '@/domain/provider-data';
import { reviewId } from '../fixtures/transaction-review';

vi.mock('server-only', () => ({}));
const fixtureClient = (rpc: unknown) => ({ rpc }) as unknown as SupabaseClient<Database>;
const document = { type: 'CPF', value: '012.345.678-90' };
const raw = {
  id: reviewId,
  accountId: reviewId,
  description: 'Pagamento sintético',
  amount: '-12.34',
  currencyCode: 'BRL',
  date: '2026-11-10',
  type: 'DEBIT',
  status: 'POSTED',
  paymentData: {
    receiver: {
      documentNumber: document,
      name: 'Nome que não é uma chave',
      accountNumber: 'proibido',
    },
    payer: { documentNumber: { type: 'CNPJ', value: '11.222.333/0001-81' } },
  },
};

test('documento opcional identifica contraparte pela direção, preservando zeros iniciais', () => {
  expect(parseCounterpartyDocument(raw.paymentData, 'DEBIT')).toEqual({
    type: 'CPF',
    value: '01234567890',
  });
  expect(parseCounterpartyDocument(raw.paymentData, 'CREDIT')).toEqual({
    type: 'CNPJ',
    value: '11222333000181',
  });
  for (const value of [
    null,
    {},
    { receiver: null },
    { receiver: { name: 'Mesmo nome' } },
    { receiver: { documentNumber: { type: 'CPF', value: '***.345.678-**' } } },
    { receiver: { documentNumber: { type: 'CPF', value: '00000000000' } } },
    { receiver: { documentNumber: { type: 'CPF', value: '1234' } } },
    { receiver: { documentNumber: { type: 'CNPJ', value: '12xx345678000199' } } },
  ])
    expect(parseCounterpartyDocument(value, 'DEBIT')).toBeNull();
});

test('schema servidor transitório descarta nomes/contas/paymentData e domínio nunca persiste documento', () => {
  const transient = transientTransactionSchema.parse(raw);
  expect(transient).toHaveProperty('counterpartyDocument', { type: 'CPF', value: '01234567890' });
  expect(transient).not.toHaveProperty('paymentData');
  expect(JSON.stringify(transient)).not.toMatch(/Nome que|proibido/);
  const account = {
    id: reviewId,
    itemId: reviewId,
    name: 'Conta sintética',
    type: 'BANK',
    subtype: 'CHECKING_ACCOUNT',
    currencyCode: 'BRL',
  };
  const normalized = normalizeTransaction(transient, account, 'a'.repeat(64));
  expect(normalized).toHaveProperty('counterpartyKey', 'a'.repeat(64));
  expect(JSON.stringify(normalized)).not.toMatch(
    /01234567890|documentNumber|counterpartyDocument|paymentData/,
  );
});

test('fingerprint usa conexão e batch privados sem guardar CPF em DTO de ingresso', async () => {
  const rpc = vi.fn(() => ({
    abortSignal: async () => ({
      error: null,
      data: {
        ok: true,
        data: { fingerprints: ['a'.repeat(64), null] },
        version: 1,
        correlationId: reviewId,
      },
    }),
  }));
  const keys = await fingerprintCounterparties(fixtureClient(rpc), reviewId, [
    { counterpartyDocument: { type: 'CPF', value: '01234567890' } },
    { counterpartyDocument: null },
  ]);
  expect(keys).toEqual(['a'.repeat(64), null]);
  expect(rpc).toHaveBeenCalledWith('fingerprint_transaction_counterparties', {
    p_connection_id: reviewId,
    p_documents: [{ type: 'CPF', value: '01234567890' }, null],
  });
});

test('metadados ausentes/malformados permanecem null e não dependem de RPC', async () => {
  const rpc = vi.fn(() => ({
    abortSignal: async () => ({ error: { message: 'SQL CPF privado' }, data: null }),
  }));
  expect(
    await fingerprintCounterparties(fixtureClient(rpc), reviewId, [{ counterpartyDocument: null }]),
  ).toEqual([null]);
  expect(rpc).not.toHaveBeenCalled();
  await expect(
    fingerprintCounterparties(fixtureClient(rpc), reviewId, [
      { counterpartyDocument: { type: 'CPF', value: '01234567890' } },
    ]),
  ).rejects.toThrow(/^PROVIDER_UNAVAILABLE$/);
});

test('resultado privado não atribui contraparte a linha sem documento nem aceita batch parcial', async () => {
  let fingerprints: (string | null)[] = ['a'.repeat(64), 'b'.repeat(64)];
  const rpc = vi.fn(() => ({
    abortSignal: async () => ({
      error: null,
      data: { ok: true, data: { fingerprints }, version: 1, correlationId: reviewId },
    }),
  }));
  const entries = [
    { counterpartyDocument: { type: 'CPF', value: '01234567890' } },
    { counterpartyDocument: null },
  ];
  expect(await fingerprintCounterparties(fixtureClient(rpc), reviewId, entries)).toEqual([
    'a'.repeat(64),
    null,
  ]);
  fingerprints = ['a'.repeat(64)];
  await expect(fingerprintCounterparties(fixtureClient(rpc), reviewId, entries)).rejects.toThrow(
    /^PROVIDER_UNAVAILABLE$/,
  );
  fingerprints = [null, null];
  await expect(fingerprintCounterparties(fixtureClient(rpc), reviewId, entries)).rejects.toThrow(
    /^PROVIDER_UNAVAILABLE$/,
  );
});
