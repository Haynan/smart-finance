import { z } from 'zod';
import { parseCivil } from '@/domain/dates/civil';

export const reconciliationRoute = '/app/conciliacao';
export type Search = Record<string, string | string[] | undefined>;

export function readPage(raw: Search[string]) {
  return typeof raw === 'string' && /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 1;
}

export function readHistory(search: Search) {
  const raw = (key: string) => (typeof search[key] === 'string' ? search[key] : '');
  const values = {
    inicio: raw('inicio'),
    fim: raw('fim'),
    conta: raw('conta'),
    busca: raw('busca'),
  };
  try {
    const dates = {
      from: values.inicio ? parseCivil(values.inicio) : '',
      to: values.fim ? parseCivil(values.fim) : '',
    };
    const account = values.conta ? z.uuid().parse(values.conta) : '';
    const term = z.string().trim().max(200).parse(values.busca);
    if (dates.from && dates.to && dates.from > dates.to)
      return {
        values,
        filters: null,
        error: 'A data inicial precisa ser anterior ou igual à final.',
      } as const;
    return { values, filters: { ...dates, account, term }, error: null } as const;
  } catch {
    return {
      values,
      filters: null,
      error: 'Revise as datas, a conta e a descrição da busca.',
    } as const;
  }
}

export function queueHref(shell: string, page: number) {
  const params = new URLSearchParams(shell);
  if (page > 1) params.set('pagina', String(page));
  return `${reconciliationRoute}?${params}`;
}

export function targetHref(id: string, shell: string, page: number) {
  const params = new URLSearchParams(shell);
  if (page > 1) params.set('pagina', String(page));
  return `${reconciliationRoute}/${id}?${params}`;
}
