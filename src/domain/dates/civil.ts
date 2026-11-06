import { z } from 'zod';

export const civilDate = z.iso.date().refine((value) => !value.startsWith('0000'));
const period = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/);

export function parseCivil(value: string) {
  const parts = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!parts) throw new RangeError('Use dd/MM/aaaa.');
  return civilDate.parse(`${parts[3]}-${parts[2]}-${parts[1]}`);
}
export function formatCivil(value: string) {
  return civilDate.parse(value).split('-').reverse().join('/');
}
export function parsePeriod(value: string) {
  if (!/^\d{2}\/\d{4}$/.test(value)) throw new RangeError('Use MM/aaaa.');
  return period.parse(value.split('/').reverse().join('-'));
}
export function formatPeriod(value: string) {
  return period.parse(value).split('-').reverse().join('/');
}
