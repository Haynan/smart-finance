import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import fc from 'fast-check';

it('US-02-02: BRL é exato, limita entrada e distingue ausência de zero', async () => {
  expect(existsSync('src/domain/money/format.ts')).toBe(true);
  const { parseBRL, formatBRL, MAX_CENTS } = await import('../../src/domain/money/format');
  expect(parseBRL('R$ 1.234,56')).toBe('123456');
  expect(parseBRL('0,01')).toBe('1');
  expect(parseBRL('0,00')).toBe('0');
  expect(parseBRL('1.234')).toBe('123400');
  expect(formatBRL(null)).toBe('Não disponível');
  expect(formatBRL('0')).toBe('R$\u00a00,00');
  expect(formatBRL('-1')).toBe('-R$\u00a00,01');
  expect(() => formatBRL('1.23')).toThrow();
  expect(parseBRL(formatBRL(MAX_CENTS))).toBe(MAX_CENTS.toString());
  for (const invalid of [
    '',
    '-1,00',
    '1,234',
    '1.23,45',
    '1234.56',
    '1e4',
    'NaN',
    'R$',
    '10000000000000,00',
    '0'.repeat(33),
  ])
    expect(() => parseBRL(invalid)).toThrow();
  fc.assert(
    fc.property(fc.bigInt({ min: 0n, max: MAX_CENTS }), (value) => {
      expect(parseBRL(formatBRL(value))).toBe(value.toString());
    }),
    { seed: 20261106, numRuns: 1000 },
  );
});

it('US-02-02: datas civis e competências não sofrem conversão de fuso', async () => {
  expect(existsSync('src/domain/dates/civil.ts')).toBe(true);
  const { parseCivil, formatCivil, parsePeriod, formatPeriod } =
    await import('../../src/domain/dates/civil');
  expect(parseCivil('29/02/2024')).toBe('2024-02-29');
  expect(formatCivil('2026-11-06')).toBe('06/11/2026');
  expect(parsePeriod('11/2026')).toBe('2026-11');
  expect(formatPeriod('2026-11')).toBe('11/2026');
  for (const invalid of ['29/02/2025', '31/04/2026', '00/01/2026', '01/01/0000', '2026-11-06'])
    expect(() => parseCivil(invalid)).toThrow();
  for (const invalid of ['13/2026', '00/2026', '1/2026', '11/0000'])
    expect(() => parsePeriod(invalid)).toThrow();
});
