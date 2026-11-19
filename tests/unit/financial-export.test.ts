import { expect, it } from 'vitest';
import { encodeCsvCell, exportFiltersSchema } from '@/domain/financial-export';

const filter = {
  dataset: 'TRANSACTIONS',
  from: '2045-02-01',
  to: '2045-03-01',
  origin: 'CSV',
  status: 'POSTED',
};

it('valida meses inclusivos e rejeita filtros que não pertencem à seleção', () => {
  expect(exportFiltersSchema.parse(filter)).toEqual(filter);
  for (const change of [
    { from: '2045-02-02' },
    { to: '2045-01-01' },
    { dataset: 'DEBTS' },
    { origin: 'OWN_TRANSFER' },
    { nextPage: 2 },
  ]) {
    expect(exportFiltersSchema.safeParse({ ...filter, ...change }).success).toBe(false);
  }
});

it('CT-41 protege texto de fórmula em CSV, inclusive depois de espaços e caracteres invisíveis', () => {
  for (const text of [
    '=1+1',
    '+11',
    '-02',
    '@teste',
    '  =1',
    '\tconta',
    '\ntexto',
    '\u200B＝1',
    "'=1",
  ]) {
    expect(encodeCsvCell(text)).toBe(`"’${text}"`);
  }
  expect(encodeCsvCell('Pagamento; "recibo"\nfevereiro')).toBe(
    '"Pagamento; ""recibo""\nfevereiro"',
  );
  expect(encodeCsvCell(null)).toBe('""');
});

it('conserva centavos inteiros assinados e valida o tipo antes de serializar', () => {
  expect(encodeCsvCell('-9007199254740993', true)).toBe('"-9007199254740993"');
  expect(encodeCsvCell('0', true)).toBe('"0"');
  expect(encodeCsvCell(null, true)).toBe('""');
  for (const cents of ['-0', '1,00', '+1', ' 100', '=1+1']) {
    expect(() => encodeCsvCell(cents, true)).toThrow();
  }
});
