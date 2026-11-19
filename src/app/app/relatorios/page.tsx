import { redirect } from 'next/navigation';
import { z } from 'zod';
import { CollectionReadError } from '@/components/collection-read-error';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { formatPeriod } from '@/domain/dates/civil';
import { financialCategoryPageSchema, financialReportSchema } from '@/domain/financial-report';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { FinancialReportView } from './financial-report-view';
import { ReportCategoryDetail } from './report-category-detail';
import { Button } from '@/components/ui/button';
import {
  ReportNavigation,
  reportHref,
  reportInterval,
  reportPageNumber,
} from './report-navigation';

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const month =
    typeof search.periodo === 'string'
      ? search.periodo
      : new Intl.DateTimeFormat('sv-SE', {
          year: 'numeric',
          month: '2-digit',
          timeZone: TIME_ZONE,
        }).format(new Date());
  const selected = incomePeriod.safeParse(`${month}-01`);
  if (!selected.success)
    return (
      <section className="stack">
        <PageHeader title="Relatórios" />
        <p role="alert">Use o campo Período para selecionar um mês válido.</p>
      </section>
    );

  const period = selected.data;
  const shell = shellQuery({ ...search, periodo: month });
  const mode = search.visao === 'caixa' ? 'caixa' : 'competencia';
  const basePage = mode === 'caixa' ? 1 : reportPageNumber(search.pagina);
  const category =
    search.categoria === 'sem-categoria'
      ? 'UNCATEGORIZED'
      : z.uuid().safeParse(search.categoria).data?.toLowerCase();
  const interval = reportInterval(search);
  if (interval === 'invalid')
    return (
      <section className="stack">
        <PageHeader title="Relatórios" />
        <p role="alert">Informe os dois meses do intervalo, com início anterior ou igual ao fim.</p>
        <PrivateLink className="action-link justify-self-start" href={reportHref(shell, { mode })}>
          Ver competência
        </PrivateLink>
      </section>
    );

  if (interval) {
    if (interval.from === interval.to)
      redirect(
        reportHref(shellQuery({ ...search, periodo: interval.from.slice(0, 7) }), {
          mode,
          page: basePage,
          ...(mode === 'competencia' && category
            ? {
                category: category === 'UNCATEGORIZED' ? 'sem-categoria' : category,
                categoryPage: reportPageNumber(search.origensPagina),
              }
            : {}),
        }),
      );

    return (
      <section className="stack">
        <PageHeader
          title="Relatórios"
          description={
            formatPeriod(interval.from.slice(0, 7)) + ' a ' + formatPeriod(interval.to.slice(0, 7))
          }
          actions={
            <Button asChild>
              <PrivateLink href={reportHref(shell, { mode, interval, exportCsv: true })}>
                Exportar intervalo em CSV
              </PrivateLink>
            </Button>
          }
        />
        <p role="status">
          O relatório exibe uma competência por vez. Exporte todo o intervalo em páginas.
        </p>
        <PrivateLink className="action-link justify-self-start" href={reportHref(shell, { mode })}>
          Ver competência
        </PrivateLink>
      </section>
    );
  }
  const heading = (
    <PageHeader
      title="Relatórios"
      description={`Período ${formatPeriod(month)}`}
      actions={
        <PrivateLink className="action-link" href={reportHref(shell, { mode, exportCsv: true })}>
          Exportar CSV
        </PrivateLink>
      }
    />
  );

  if (mode === 'competencia' && search.categoria !== undefined) {
    if (!category)
      return (
        <section className="stack">
          {heading}
          <ReportNavigation mode={mode} shell={shell} />
          <p role="alert">Selecione uma categoria válida.</p>
        </section>
      );
    const categoryPage = reportPageNumber(search.origensPagina);
    const response = await client.rpc('list_financial_report_category', {
      p_period: period,
      p_category: category,
      p_page: categoryPage,
    });
    const result = parseResult(response.error ? null : response.data, financialCategoryPageSchema);
    const detail =
      result.ok &&
      result.data.period === period &&
      result.data.page === categoryPage &&
      result.data.id === (category === 'UNCATEGORIZED' ? null : category)
        ? result.data
        : null;
    const last = detail ? Math.max(1, Math.ceil(detail.total / detail.pageSize)) : categoryPage;
    if (categoryPage > last)
      redirect(
        reportHref(shell, {
          page: basePage,
          category: category === 'UNCATEGORIZED' ? 'sem-categoria' : category,
          categoryPage: last,
        }),
      );
    return (
      <section className="stack">
        {heading}
        <ReportNavigation mode={mode} shell={shell} />
        {detail ? (
          <ReportCategoryDetail category={detail} shell={shell} basePage={basePage} />
        ) : (
          <CollectionReadError
            href={reportHref(shell, {
              page: basePage,
              category: category === 'UNCATEGORIZED' ? 'sem-categoria' : category,
              categoryPage,
            })}
            message="Não foi possível consultar os gastos desta categoria."
          />
        )}
      </section>
    );
  }

  const [response, people] = await Promise.all([
    client.rpc('read_financial_report', { p_period: period, p_page: basePage }),
    mode === 'competencia'
      ? client
          .from('household_members')
          .select('id,profiles!household_members_user_id_fkey(display_name)')
          .eq('household_id', membership.household_id)
          .eq('active', true)
      : null,
  ]);
  const result = parseResult(response.error ? null : response.data, financialReportSchema);
  const data =
    result.ok && result.data.period === period && result.data.categories.page === basePage
      ? result.data
      : null;
  const last = data
    ? Math.max(1, Math.ceil(data.categories.total / data.categories.pageSize))
    : basePage;
  if (basePage > last) redirect(reportHref(shell, { mode, page: last }));
  const names: [string, string] = ['Integrante A', 'Integrante B'];
  for (const index of [0, 1] as const) {
    const name = people?.data?.find(({ id }) => id === data?.report?.settlement?.members[index])
      ?.profiles.display_name;
    if (name) names[index] = name;
  }
  return (
    <section className="stack">
      {heading}
      {data ? (
        <FinancialReportView data={data} mode={mode} names={names} shell={shell} />
      ) : (
        <>
          <ReportNavigation mode={mode} shell={shell} />
          <CollectionReadError
            href={reportHref(shell, { mode, page: basePage })}
            message="Não foi possível consultar o relatório desta competência."
          />
        </>
      )}
    </section>
  );
}
