import { shellQuery } from '@/domain/navigation';
export function billPage(raw: unknown) {
  return typeof raw === 'string' && /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 1;
}
export function billQuery(search: Record<string, string | string[] | undefined>) {
  const q = new URLSearchParams(shellQuery(search));
  for (const key of ['conta', 'fonte', 'pagina', 'fontesPagina', 'itensPagina', 'comprasPagina'])
    if (typeof search[key] === 'string') q.set(key, search[key]);
  return q;
}
