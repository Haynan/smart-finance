import { expect, it, vi } from 'vitest';
import fc from 'fast-check';

it('US-03-01 / CT-06,07: calendário preserva âncora e quantidade finita', async () => {
  const { anchoredMonth, installmentDates } = await import('@/domain/dates/calendar');
  expect(installmentDates('2026-01-31', 3)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31']);
  expect(installmentDates('2024-01-31', 3)).toEqual(['2024-01-31', '2024-02-29', '2024-03-31']);
  expect(installmentDates('2026-12-10', 6)).toEqual([
    '2026-12-10',
    '2027-01-10',
    '2027-02-10',
    '2027-03-10',
    '2027-04-10',
    '2027-05-10',
  ]);
  expect(anchoredMonth('2024-02-29', 48)).toBe('2028-02-29');
  expect(anchoredMonth('0001-01-31', 1)).toBe('0001-02-28');
  expect(anchoredMonth('0004-01-31', 1)).toBe('0004-02-29');
  for (const offset of [-1, 1.5, NaN, Infinity])
    expect(() => anchoredMonth('2026-01-31', offset)).toThrow();
  expect(() => anchoredMonth('9999-12-31', 1)).toThrow();
  expect(() => anchoredMonth('2026-01-31', Number.MAX_SAFE_INTEGER)).toThrow();
  expect(() => anchoredMonth('2026-02-30', 1)).toThrow();
  expect(() => installmentDates('2026-01-01', 0)).toThrow();
  fc.assert(
    fc.property(fc.integer({ min: 2000, max: 2100 }), (year) => {
      const dates = installmentDates(`${year}-01-31`, 12);
      expect(dates).toHaveLength(12);
      expect(dates[2]).toBe(`${year}-03-31`);
      expect(
        dates.every(
          (date, index) => date.slice(0, 7) === `${year}-${String(index + 1).padStart(2, '0')}`,
        ),
      ).toBe(true);
    }),
    { seed: 20261106, numRuns: 1000 },
  );
}, 15000);

it('US-03-01 / CT-49: origem é preservada; só instantes explícitos convertem o dia', async () => {
  const { sourceDate } = await import('@/domain/dates/calendar');
  expect(sourceDate('20261106', 'civil')).toEqual({
    raw: '20261106',
    semantic: 'civil',
    civil: '2026-11-06',
    instant: null,
  });
  expect(sourceDate('2026-11-06', 'civil').civil).toBe('2026-11-06');
  expect(sourceDate('2026-11-06T00:30:00Z', 'instant')).toEqual({
    raw: '2026-11-06T00:30:00Z',
    semantic: 'instant',
    civil: '2026-11-05',
    instant: '2026-11-06T00:30:00.000Z',
  });
  expect(sourceDate('2026-11-06T00:30:00-03:00', 'instant').civil).toBe('2026-11-06');
  for (const [raw, semantic] of [
    ['20260230', 'civil'],
    ['2026-11-06T00:30:00Z', 'civil'],
    ['2026-11-06', 'instant'],
    ['2026-11-06T00:30:00', 'instant'],
    ['0001-01-01T00:30:00Z', 'instant'],
    ['2026-11-06', 'unknown'],
  ] as const)
    expect(() => sourceDate(raw, semantic as 'civil' | 'instant')).toThrow();
});

it('US-03-01: timezone do host não muda vencimento ou proveniência', async () => {
  const { anchoredMonth, sourceDate } = await import('@/domain/dates/calendar');
  try {
    for (const timezone of ['UTC', 'America/Los_Angeles', 'Pacific/Kiritimati']) {
      vi.stubEnv('TZ', timezone);
      expect(anchoredMonth('2026-01-31', 2)).toBe('2026-03-31');
      expect(sourceDate('20261106', 'civil').civil).toBe('2026-11-06');
      expect(sourceDate('2026-11-06T00:30:00Z', 'instant').civil).toBe('2026-11-05');
    }
  } finally {
    vi.unstubAllEnvs();
  }
});
