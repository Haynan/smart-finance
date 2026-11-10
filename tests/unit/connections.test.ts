import { existsSync } from 'node:fs';
import assert from 'node:assert/strict';
import { test, expect, vi } from 'vitest';

const itemId = '11111111-1111-4111-8111-111111111111';
const connector = { id: 10, name: 'Banco sintético', isSandbox: true };
const item = { id: itemId, connector: { id: 10 }, status: 'UPDATED' };
async function domain() {
  assert.ok(existsSync('src/domain/connections.ts'), 'US-04-01: contrato de conexão ausente');
  return import('../../src/domain/connections');
}

test('US-04-01: configuração aceita somente slot e item, sem credenciais no formulário', async () => {
  const { connectionFields } = await domain();
  expect(connectionFields.parse({ slot: 'A', itemId })).toEqual({ slot: 'A', itemId });
  for (const invalid of [
    { slot: 'C', itemId },
    { slot: 'A', itemId: 'desconhecido' },
    { slot: 'A', itemId, clientSecret: 'segredo-sintetico' },
  ])
    expect(connectionFields.safeParse(invalid).success).toBe(false);
});

test('US-04-03: reconexão exige o vínculo anterior e sua versão, sem trocar a conta interna', async () => {
  const { reconnectFields } = await domain();
  expect(reconnectFields).toBeDefined();
  const input = {
    connectionId: itemId,
    oldAliasId: '33333333-3333-4333-8333-333333333333',
    oldAliasVersion: 2,
    externalAccountId: 'nova-referencia',
    reason: 'Renovar correspondência sintética',
  };
  expect(reconnectFields.parse(input)).toEqual(input);
  for (const invalid of [
    { ...input, oldAliasId: '' },
    { ...input, oldAliasVersion: 0 },
    { ...input, oldAliasVersion: 1.5 },
    { ...input, externalAccountId: '' },
    { ...input, accountId: crypto.randomUUID() },
    { ...input, mode: 'personal' },
    { ...input, reason: 'x' },
  ])
    expect(reconnectFields.safeParse(invalid).success).toBe(false);
});

test('US-04-01 / CT-38: somente o titular ativo com aceite vigente administra seu slot', async () => {
  const { assertConnectionOwner } = await domain();
  const member = {
    member_order: 0,
    active: true,
    shared_policy_accepted_at: '2026-11-09T00:00:00Z',
    accepted_policy_version: 'shared-v1',
    shared_policy_version: 'shared-v1',
  };
  expect(() => assertConnectionOwner(member, 'A')).not.toThrow();
  expect(() => assertConnectionOwner({ ...member, member_order: 1 }, 'B')).not.toThrow();
  for (const [actor, slot] of [
    [member, 'B'],
    [{ ...member, active: false }, 'A'],
    [{ ...member, member_order: 2 }, 'A'],
    [{ ...member, shared_policy_accepted_at: null }, 'A'],
    [{ ...member, accepted_policy_version: 'shared-v0' }, 'A'],
    [{ ...member, shared_policy_version: null }, 'A'],
  ] as const)
    expect(() => assertConnectionOwner(actor, slot)).toThrow('FORBIDDEN');
});

test('US-04-01 / CT-57,60: prova de item/conector é obrigatória e modo não tem fallback', async () => {
  const { verifyConnection } = await domain();
  expect(verifyConnection('sandbox', itemId, item, connector)).toEqual({
    itemId,
    connectorId: 10,
    connectorName: 'Banco sintético',
    status: 'UPDATED',
    consentExpiresAt: null,
  });
  expect(() => verifyConnection('mock', itemId, item, connector)).not.toThrow();
  expect(() =>
    verifyConnection('personal', itemId, item, { ...connector, isSandbox: false }),
  ).not.toThrow();
  expect(() =>
    verifyConnection('sandbox', itemId, item, { ...connector, isSandbox: false }),
  ).toThrow('FORBIDDEN');
  expect(() => verifyConnection('personal', itemId, item, connector)).toThrow('FORBIDDEN');
  expect(() => verifyConnection('sandbox', itemId, item, { id: 10, name: 'Sem prova' })).toThrow(
    'PROVIDER_UNAVAILABLE',
  );
  expect(() =>
    verifyConnection('sandbox', itemId, { ...item, id: crypto.randomUUID() }, connector),
  ).toThrow('PROVIDER_UNAVAILABLE');
  expect(() => verifyConnection('sandbox', itemId, item, { ...connector, id: 20 })).toThrow(
    'PROVIDER_UNAVAILABLE',
  );
  expect(() => verifyConnection('sandbox', itemId, null, connector)).toThrow(
    'PROVIDER_UNAVAILABLE',
  );
});

test('US-04-01 / CT-20: estado e expiração permanecem explícitos sem inventar zero', async () => {
  const { verifyConnection } = await domain();
  const expires = '2026-12-01T00:00:00.000Z';
  expect(
    verifyConnection(
      'sandbox',
      itemId,
      { ...item, status: 'LOGIN_ERROR', consentExpiresAt: expires },
      connector,
    ),
  ).toMatchObject({ status: 'LOGIN_ERROR', consentExpiresAt: expires });
  expect(() =>
    verifyConnection('sandbox', itemId, { ...item, consentExpiresAt: 'inválida' }, connector),
  ).toThrow('PROVIDER_UNAVAILABLE');
});

test('US-04-01: segundo titular pessoal exige elegibilidade confirmada, sem bloquear sintéticos', async () => {
  const { assertFamilyEligibility } = await domain();
  for (const state of ['UNVERIFIED', 'DECLINED'] as const) {
    expect(() => assertFamilyEligibility('personal', state, true)).toThrow('FORBIDDEN');
    expect(() => assertFamilyEligibility('personal', state, false)).not.toThrow();
    expect(() => assertFamilyEligibility('sandbox', state, true)).not.toThrow();
    expect(() => assertFamilyEligibility('mock', state, true)).not.toThrow();
  }
  expect(() => assertFamilyEligibility('personal', 'APPROVED', true)).not.toThrow();
});

test('US-04-01 / CT-20: consulta de contas exige produto atualizado e autorização ainda válida', async () => {
  const { assertProductReady } = await domain();
  expect(assertProductReady).toBeTypeOf('function');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-11-09T12:00:00.000Z'));
  try {
    const ready = { ...item, executionStatus: 'SUCCESS' };
    expect(() => assertProductReady(ready, 'accounts')).not.toThrow();
    for (const status of ['UPDATING', 'OUTDATED'])
      expect(() => assertProductReady({ ...ready, status }, 'accounts')).toThrow(
        'PROVIDER_UNAVAILABLE',
      );
    expect(() => assertProductReady(item, 'accounts')).toThrow('PROVIDER_UNAVAILABLE');
    expect(() => assertProductReady(null, 'accounts')).toThrow('PROVIDER_UNAVAILABLE');
    for (const date of ['2026-11-08T12:00:00.000Z', '2026-11-09T12:00:00.000Z'])
      expect(() => assertProductReady({ ...ready, consentExpiresAt: date }, 'accounts')).toThrow(
        'CONSENT_EXPIRED',
      );
    expect(() =>
      assertProductReady({ ...ready, consentExpiresAt: '2026-12-01T12:00:00.000Z' }, 'accounts'),
    ).not.toThrow();
    const partial = {
      ...ready,
      executionStatus: 'PARTIAL_SUCCESS',
      statusDetail: { accounts: { isUpdated: true }, transactions: { isUpdated: false } },
    };
    expect(() => assertProductReady(partial, 'accounts')).not.toThrow();
    expect(() => assertProductReady(partial, 'transactions')).toThrow('PROVIDER_UNAVAILABLE');
    expect(() => assertProductReady({ ...partial, statusDetail: null }, 'accounts')).toThrow(
      'PROVIDER_UNAVAILABLE',
    );
    expect(() => assertProductReady({ ...partial, executionStatus: 'ERROR' }, 'accounts')).toThrow(
      'PROVIDER_UNAVAILABLE',
    );
  } finally {
    clock.mockRestore();
  }
});

test('US-04-05: autorização revogada ou ação no Dashboard bloqueia leitura antes de listar contas', async () => {
  const { assertProductReady } = await domain();
  const ready = { ...item, executionStatus: 'SUCCESS' };
  for (const executionStatus of ['USER_AUTHORIZATION_REVOKED', 'USER_AUTHORIZATION_NOT_GRANTED'])
    expect(() => assertProductReady({ ...ready, executionStatus }, 'accounts')).toThrow(
      'AUTHORIZATION_REQUIRED',
    );
  for (const status of ['LOGIN_ERROR', 'WAITING_USER_INPUT'])
    expect(() => assertProductReady({ ...ready, status }, 'accounts')).toThrow(
      'AUTHORIZATION_REQUIRED',
    );
});
