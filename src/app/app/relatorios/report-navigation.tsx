import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';

export type ReportMode = 'competencia' | 'caixa';

export function reportPageNumber(value: unknown) {
  return typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value) ? Number(value) : 1;
}

export function reportHref(
  shell: string,
  options: {
    mode?: ReportMode;
    page?: number;
    category?: string;
    categoryPage?: number;
  } = {},
) {
  const query = new URLSearchParams(shell);
  if (options.mode === 'caixa') query.set('visao', 'caixa');
  if (options.page && options.page > 1) query.set('pagina', String(options.page));
  if (options.category) query.set('categoria', options.category);
  if (options.categoryPage && options.categoryPage > 1)
    query.set('origensPagina', String(options.categoryPage));
  return `/app/relatorios${query.size ? `?${query}` : ''}`;
}

export function ReportNavigation({ mode, shell }: { mode: ReportMode; shell: string }) {
  return (
    <nav aria-label="Base do relatório" className="flex flex-wrap gap-2">
      {(
        [
          ['competencia', 'Competência'],
          ['caixa', 'Caixa'],
        ] as const
      ).map(([value, label]) => (
        <Button asChild key={value} variant={value === mode ? 'default' : 'outline'}>
          <PrivateLink
            href={reportHref(shell, { mode: value })}
            aria-current={value === mode ? 'page' : undefined}
          >
            {label}
          </PrivateLink>
        </Button>
      ))}
    </nav>
  );
}
