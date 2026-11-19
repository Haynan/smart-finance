import { PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { reportHref, reportInterval } from '../report-navigation';
import { ExportEditor } from './export-editor';

export default async function ReportExportPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await privatePage();
  const search = await searchParams;
  const month =
    typeof search.periodo === 'string'
      ? search.periodo
      : new Intl.DateTimeFormat('sv-SE', {
          year: 'numeric',
          month: '2-digit',
          timeZone: TIME_ZONE,
        }).format(new Date());
  const period = incomePeriod.safeParse(`${month}-01`);
  const shell = shellQuery({ ...search, periodo: month });
  const mode = search.visao === 'caixa' ? 'caixa' : 'competencia';

  const interval = reportInterval(search);
  return (
    <section className="stack">
      <PageHeader
        title="Exportação CSV"
        actions={
          <PrivateLink
            className="action-link"
            href={reportHref(shell, {
              mode,
              interval: interval === 'invalid' ? undefined : (interval ?? undefined),
            })}
          >
            Voltar aos relatórios
          </PrivateLink>
        }
      />
      {!period.success ? (
        <p role="alert">Use o campo Período para selecionar um mês válido.</p>
      ) : interval === 'invalid' ? (
        <p role="alert">Informe os dois meses do intervalo, com início anterior ou igual ao fim.</p>
      ) : (
        <ExportEditor
          key={[period.data, interval?.from, interval?.to].join('/')}
          period={period.data}
          initialRange={interval ?? undefined}
        />
      )}
    </section>
  );
}
