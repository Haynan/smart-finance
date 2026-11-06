import Decimal from 'decimal.js';

export const MAX_CENTS = 999999999999999n;

export function parseBRL(input: string) {
  if (input.length > 32) throw new RangeError('Valor acima do limite permitido.');
  const value = input.trim().replace(/^R\$\s*/, '');
  if (!/^(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d{1,2})?$/.test(value))
    throw new RangeError('Informe um valor em reais, com até dois centavos.');
  const cents = new Decimal(value.replaceAll('.', '').replace(',', '.')).times(100).toFixed(0);
  if (BigInt(cents) > MAX_CENTS) throw new RangeError('Valor acima do limite permitido.');
  return cents;
}

export function formatBRL(value: string | bigint | null) {
  if (value === null) return 'Não disponível';
  if (typeof value === 'string' && !/^-?\d+$/.test(value))
    throw new RangeError('Valor em centavos inválido.');
  const cents = BigInt(value);
  const absolute = cents < 0n ? -cents : cents;
  return `${cents < 0n ? '-' : ''}R$\u00a0${(absolute / 100n).toLocaleString('pt-BR')},${(absolute % 100n).toString().padStart(2, '0')}`;
}
