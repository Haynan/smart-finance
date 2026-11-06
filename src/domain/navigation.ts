export function shellQuery(input: Record<string, string | string[] | undefined>) {
  const search = new URLSearchParams();
  if (typeof input.periodo === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(input.periodo))
    search.set('periodo', input.periodo);
  if (input.perspectiva === 'casal' || input.perspectiva === 'a' || input.perspectiva === 'b')
    search.set('perspectiva', input.perspectiva);
  if (input.ocultar === '1') search.set('ocultar', '1');
  return search.toString();
}
