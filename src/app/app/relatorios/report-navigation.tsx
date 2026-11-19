import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';

import { incomePeriod } from '@/domain/money/income';

export type ReportInterval = { from: string; to: string };

export function reportInterval(search: { inicio?: unknown; fim?: unknown }) {
  if (search.inicio === undefined && search.fim === undefined) return null;
  const from = incomePeriod.safeParse(
    typeof search.inicio === 'string' ? search.inicio + '-01' : null,
  );
  const to = incomePeriod.safeParse(typeof search.fim === 'string' ? search.fim + '-01' : null);
  if (!from.success || !to.success || from.data > to.data) return 'invalid';
  return { from: from.data, to: to.data };
}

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
    interval?: ReportInterval;
    exportCsv?: boolean;
  } = {},
) {
  const query = new URLSearchParams(shell);
  if (options.mode === 'caixa') query.set('visao', 'caixa');
  if (options.page && options.page > 1) query.set('pagina', String(options.page));
  if (options.category) query.set('categoria', options.category);
  if (options.categoryPage && options.categoryPage > 1)
    query.set('origensPagina', String(options.categoryPage));
  if (options.interval) {
    query.set('inicio', options.interval.from.slice(0, 7));
    query.set('fim', options.interval.to.slice(0, 7));
  }
  const route = options.exportCsv ? '/app/relatorios/exportar' : '/app/relatorios';
  return query.size ? route + '?' + query : route;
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
