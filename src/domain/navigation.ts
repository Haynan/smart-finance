export function shellQuery(input: Record<string, string | string[] | undefined>) {
  const search = new URLSearchParams();
  if (typeof input.periodo === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(input.periodo))
    search.set('periodo', input.periodo);
  if (input.perspectiva === 'casal' || input.perspectiva === 'a' || input.perspectiva === 'b')
    search.set('perspectiva', input.perspectiva);
  if (input.ocultar === '1') search.set('ocultar', '1');
  return search.toString();
}

export function visibilityHref(href: string, hidden: boolean) {
  if (!/^\/app(?:\/|[?#]|$)/.test(href)) return href;
  const url = new URL(href, 'https://local.invalid');
  if (hidden) url.searchParams.set('ocultar', '1');
  else url.searchParams.delete('ocultar');
  return `${url.pathname}${url.search}${url.hash}`;
}
