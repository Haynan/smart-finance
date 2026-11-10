import { expect, test } from 'vitest';
import { parseResult, commandLog } from '@/server/commands/result';

test('US-04-04: comandos preservam conflito de lease e limites sem expor payload', () => {
  const correlationId = '11111111-1111-4111-8111-111111111111';
  for (const code of [
    'RATE_LIMITED',
    'LEASE_LOST',
    'RETRY_EXHAUSTED',
    'MAPPING_REQUIRED',
    'CREDENTIALS_REQUIRED',
    'AUTHORIZATION_REQUIRED',
    'PROVIDER_REJECTED',
    'QUOTA_BLOCKED',
  ]) {
    const result = parseResult({
      ok: false,
      code,
      message: 'Ação necessária.',
      correlationId,
      retryAfterSeconds: 45,
    });
    expect(result).toMatchObject({ ok: false, code, retryAfterSeconds: 45 });
    expect(commandLog(result, 'sync.resume')).toEqual({
      event: 'sync.resume',
      ok: false,
      code,
      correlationId,
    });
  }
});
