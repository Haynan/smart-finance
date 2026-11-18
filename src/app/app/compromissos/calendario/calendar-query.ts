import { civilDate } from '@/domain/dates/civil';
import { shellQuery } from '@/domain/navigation';

export const calendarRoute = '/app/compromissos/calendario';
export const calendarStatuses = {
  PLANNED: 'A vencer',
  OPEN: 'Em aberto',
  PARTIAL: 'Parcialmente quitada',
  SETTLED: 'Quitada',
  REPORTED: 'Aguardando conciliação',
  MISSING_PAYMENT: 'Pagamento não localizado',
};
type Search = Record<string, string | string[] | undefined>;

export function calendarPage(raw: string | string[] | undefined) {
  return typeof raw === 'string' && /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 1;
}

export function calendarQuery(search: Search, month: string) {
  const params = new URLSearchParams(shellQuery({ ...search, periodo: month }));
  const status =
    typeof search.situacao === 'string' && Object.hasOwn(calendarStatuses, search.situacao)
      ? (search.situacao as keyof typeof calendarStatuses)
      : null;
  const mode = search.visao === 'calendario' ? 'calendar' : 'list';
  const parsed = civilDate.safeParse(search.dia);
  const date = parsed.success && parsed.data.slice(0, 7) === month ? parsed.data : null;
  if (mode === 'calendar') params.set('visao', 'calendario');
  if (date) params.set('dia', date);
  if (status) params.set('situacao', status);
  return { params, mode, date, status } as const;
}

export function calendarMonth(month: string) {
  const first = new Date(`${month}-01T00:00:00Z`);
  const startDay = first.getUTCDay();
  first.setUTCMonth(first.getUTCMonth() + 1, 0);
  return { startDay, days: first.getUTCDate() };
}
