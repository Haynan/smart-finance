import { shellQuery } from '@/domain/navigation';

export function planPage(search: Record<string, string | string[] | undefined>) {
  const number =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  return { number, shell: shellQuery(search) };
}

export function planPagination(path: string, shell: string, page: number, total: number) {
  const href = (target: number) => {
    const query = new URLSearchParams(shell);
    query.set('pagina', String(target));
    return `${path}?${query}`;
  };
  return {
    page,
    total,
    pageSize: 50,
    previousHref: page > 1 ? href(page - 1) : null,
    nextHref: page * 50 < total ? href(page + 1) : null,
  };
}
