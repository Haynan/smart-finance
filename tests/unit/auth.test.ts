import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';

it('US-01-02: callback aceita apenas destinos internos previstos', async () => {
  expect(existsSync('src/server/auth/policy.ts')).toBe(true);
  const { safeDestination } = await import('../../src/server/auth/policy');
  expect(safeDestination(null)).toBe('/app');
  expect(safeDestination('/settings/security')).toBe('/settings/security');
  for (const url of [
    'https://evil.invalid',
    '//evil.invalid',
    '/\\evil.invalid',
    'javascript:alert(1)',
    '/app\r\nLocation: evil',
    '/unknown',
    '/app/../../auth/callback',
  ]) {
    expect(() => safeDestination(url)).toThrow();
  }
});

it('US-01-02/03: sessão ausente, sem família ou AAL1 não libera finanças', async () => {
  expect(existsSync('src/server/auth/policy.ts')).toBe(true);
  const { assertAccess } = await import('../../src/server/auth/policy');
  expect(() => assertAccess(null, null, true)).toThrow('AUTH_REQUIRED');
  expect(() => assertAccess({ sub: 'a', aal: 'aal2' }, null, true)).toThrow('FORBIDDEN');
  const membership = { user_id: 'a', active: true };
  expect(() => assertAccess({ sub: 'a', aal: 'aal1' }, membership, true)).toThrow('MFA_REQUIRED');
  expect(() => assertAccess({ sub: 'b', aal: 'aal2' }, membership, true)).toThrow('FORBIDDEN');
  expect(() =>
    assertAccess({ sub: 'a', aal: 'aal2' }, { ...membership, active: false }, true),
  ).toThrow('FORBIDDEN');
  expect(() => assertAccess({ sub: 'a', aal: 'aal1' }, membership, false)).not.toThrow();
  expect(() => assertAccess({ sub: 'a', aal: 'aal2' }, membership, true)).not.toThrow();
});
