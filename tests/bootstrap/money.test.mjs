import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

test('US-00-03 / CT-01,04: centavos conservados e desempate estável', async () => {
  assert.ok(existsSync('src/domain/money/allocate.ts'), 'Rateio monetário ainda ausente');
  const { allocate } = await import('../../src/domain/money/allocate.ts');
  assert.deepEqual(allocate(80000n, [700000n, 300000n]), [56000n, 24000n]);
  assert.deepEqual(allocate(1n, [1n, 1n]), [1n, 0n]);
});
