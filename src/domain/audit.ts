import { shellQuery } from './navigation';
type Search = Record<string, string | string[] | undefined>;
export function auditQuery(input: Search) {
  const page =
    typeof input.pagina === 'string' && /^[1-9]\d{0,4}$/.test(input.pagina)
      ? Number(input.pagina)
      : 1;
  const action =
    input.tipo === 'household.rename' ||
    input.tipo === 'sharing.accept' ||
    input.tipo === 'income.confirm' ||
    input.tipo === 'commitment.create'
      ? input.tipo
      : '';
  return { page, action, ascending: input.ordem === 'asc', shell: shellQuery(input) };
}
export function auditHref(query: ReturnType<typeof auditQuery>, page: number) {
  const search = new URLSearchParams(query.shell);
  if (query.action) search.set('tipo', query.action);
  search.set('ordem', query.ascending ? 'asc' : 'desc');
  search.set('pagina', String(page));
  return `/app/configuracoes?${search}`;
}
export function auditReturn(value: string | string[] | undefined) {
  if (typeof value !== 'string' || !value.startsWith('/app/configuracoes?'))
    return '/app/configuracoes';
  const search = new URLSearchParams(value.slice('/app/configuracoes?'.length));
  const query = auditQuery(Object.fromEntries(search));
  return auditHref(query, query.page);
}
