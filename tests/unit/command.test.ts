import { expect, it } from 'vitest';
import { z } from 'zod';
import { existsSync } from 'node:fs';

it('US-04-01 / CT-20: autorização expirada mantém código próprio no resultado', async () => {
  const { parseResult } = await import('@/server/commands/result');
  const result = {
    ok: false,
    code: 'CONSENT_EXPIRED',
    message: 'Renove a autorização no Dashboard oficial.',
    correlationId: crypto.randomUUID(),
  };
  expect(parseResult(result)).toEqual(result);
});

it('US-03-05: excesso de alocação mantém código e mensagem estáveis', async () => {
  const { parseResult } = await import('@/server/commands/result');
  const failure = {
    ok: false,
    code: 'ALLOCATION_EXCEEDS_BALANCE',
    message: 'O pagamento excede o saldo ainda aberto.',
    correlationId: crypto.randomUUID(),
  };
  expect(parseResult(failure)).toEqual(failure);
});

it('US-03-02: contrato comum valida dados financeiros sem impor nome de família', async () => {
  const { parseResult } = await import('@/server/commands/result');
  const value = {
    ok: true,
    data: { cents: '700000' },
    version: 1,
    correlationId: '11111111-1111-4111-8111-111111111111',
  };
  expect(parseResult(value, z.object({ cents: z.string() }))).toEqual(value);
  expect(
    parseResult({ ...value, data: { cents: 700000 } }, z.object({ cents: z.string() })),
  ).toMatchObject({ ok: false, code: 'PROVIDER_UNAVAILABLE' });
  expect(
    parseResult({
      ok: false,
      code: 'PERIOD_CLOSED',
      message: 'Competência fechada.',
      correlationId: value.correlationId,
    }),
  ).toMatchObject({ ok: false, code: 'PERIOD_CLOSED' });
});

it('US-01-05: resultado tipado e log não expõem payload nem erros SQL', async () => {
  expect(existsSync('src/server/commands/result.ts')).toBe(true);
  const { parseResult, commandLog } = await import('../../src/server/commands/result');
  const id = '11111111-1111-4111-8111-111111111111';
  const success = {
    ok: true as const,
    data: { name: 'Nome privado' },
    version: 2,
    correlationId: id,
  };
  expect(parseResult(success)).toEqual(success);
  expect(commandLog(success)).toEqual({ event: 'household.rename', ok: true, correlationId: id });
  const bad = parseResult({ message: 'SQL secreto', stack: 'token-secreto' });
  expect(bad).toMatchObject({ ok: false, code: 'PROVIDER_UNAVAILABLE' });
  expect(JSON.stringify(commandLog(bad))).not.toMatch(/secreto|privado/);
  expect(
    commandLog(
      parseResult({
        ok: false,
        code: 'VERSION_CONFLICT',
        message: 'Recarregue.',
        correlationId: id,
      }),
    ),
  ).toEqual({ event: 'household.rename', ok: false, code: 'VERSION_CONFLICT', correlationId: id });
});
