import Decimal from 'decimal.js';

export const MAX_CENTS = 999999999999999n;
const MoneyDecimal = Decimal.clone({ precision: 40 });

export function centsValue(input: string): bigint {
  if (typeof input !== 'string' || input.length > 16 || !/^-?\d+$/.test(input))
    throw new RangeError('Informe centavos como texto inteiro.');
  const value = BigInt(input);
  if (value > MAX_CENTS || value < -MAX_CENTS)
    throw new RangeError('Valor acima do limite permitido.');
  return value;
}

export function decimalToCents(input: string): string {
  if (typeof input !== 'string' || input.length > 32 || !/^-?\d+(?:\.\d{1,2})?$/.test(input))
    throw new RangeError('Informe decimal sem agrupamento, com até dois centavos.');
  return centsValue(new MoneyDecimal(input).times(100).toFixed(0)).toString();
}
