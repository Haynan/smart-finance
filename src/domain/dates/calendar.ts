import { addMonths, format, parseISO } from 'date-fns';
import { tz } from '@date-fns/tz';
import { z } from 'zod';
import { civilDate } from './civil';
import { assertInstallmentCount } from '../installments';

export const TIME_ZONE = 'America/Fortaleza';
const context = { in: tz(TIME_ZONE) };

export function anchoredMonth(first: string, offset: number): string {
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new RangeError('Intervalo mensal deve ser um inteiro não negativo.');
  const start = parseISO(civilDate.parse(first), context);
  return civilDate.parse(format(addMonths(start, offset, context), 'uuuu-MM-dd', context));
}

export function installmentDates(first: string, count: number): string[] {
  assertInstallmentCount(count);
  // Cada mês parte da âncora original; fevereiro não redefine o vencimento de março.
  return Array.from({ length: count }, (_, index) => anchoredMonth(first, index));
}

export function sourceDate(raw: string, semantic: 'civil' | 'instant') {
  if (semantic === 'civil') {
    const value = /^\d{8}$/.test(raw)
      ? `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6)}`
      : raw;
    return { raw, semantic, civil: civilDate.parse(value), instant: null };
  }
  if (semantic !== 'instant') throw new RangeError('Informe a semântica da data de origem.');
  const instant = parseISO(z.iso.datetime({ offset: true }).parse(raw));
  return {
    raw,
    semantic,
    civil: civilDate.parse(format(instant, 'uuuu-MM-dd', context)),
    instant: instant.toISOString(),
  };
}
