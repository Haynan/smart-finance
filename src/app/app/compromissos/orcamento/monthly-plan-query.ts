export const budgetRoute = '/app/compromissos/orcamento';

export function budgetPage(value: string | string[] | undefined) {
  return typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value) ? Number(value) : 1;
}

export function budgetHref(
  shell: string,
  page: number,
  incomesPage: number,
  incomeId: string | null,
) {
  const params = new URLSearchParams(shell);
  if (page > 1) params.set('pagina', String(page));
  if (incomesPage > 1) params.set('receitasPagina', String(incomesPage));
  if (incomeId) params.set('receita', incomeId);
  return `${budgetRoute}?${params}`;
}
