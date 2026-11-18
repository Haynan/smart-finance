import { redirect } from 'next/navigation';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { VisibilityField } from '@/components/privacy';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { CalendarNotices } from './calendar-notices';
import { CalendarResults } from './calendar-results';
import { CalendarSync, readCalendarSync } from './calendar-sync';
import {
  calendarMonth,
  calendarPage,
  calendarQuery,
  calendarRoute,
  calendarStatuses,
} from './calendar-query';

export default async function Calendar({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const localMonth = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    timeZone: TIME_ZONE,
  }).format(new Date());
  const month = typeof search.periodo === 'string' ? search.periodo : localMonth;
  const period = incomePeriod.safeParse(`${month}-01`);
  if (!period.success) {
    return (
      <section className="stack">
        <PageHeader title="Calendário" />
        <p role="alert">Use o campo Período para selecionar um mês válido.</p>
      </section>
    );
  }
  const { params, mode, date, status } = calendarQuery(search, month);
  const scope = shellQuery({ ...search, periodo: month });
  const page = calendarPage(search.pagina);
  const noticesPage = calendarPage(search.avisosPagina);
  const pageSize = 20;
  const household = membership.household_id;
  const end = `${month}-${calendarMonth(month).days}`;
  const rows = client
    .from('calendar_occurrences_read')
    .select(
      'id,description,due_date,expected_cents,estimated_cents,adjusted_due_cents,calendar_payment_status,reported_version,reported_payment_id',
      {
        count: 'exact',
      },
    )
    .eq('household_id', household);
  if (date) rows.eq('due_date', date);
  else rows.gte('due_date', period.data).lte('due_date', end);
  if (status) rows.eq('calendar_payment_status', status);

  const [records, notices, sync, dayCounts] = await Promise.all([
    rows
      .order('due_date')
      .order('id')
      .range((page - 1) * pageSize, page * pageSize - 1),
    client
      .from('calendar_notices_read')
      .select('id,kind,entity_id,label,event_on', { count: 'exact' })
      .eq('household_id', household)
      .order('event_on', { ascending: false })
      .order('id')
      .range((noticesPage - 1) * pageSize, noticesPage * pageSize - 1),
    readCalendarSync(client, household),
    mode === 'calendar'
      ? client
          .rpc('calendar_month_day_counts', {
            p_month: period.data,
            p_household: household,
            ...(status ? { p_status: status } : {}),
          })
          .limit(31)
      : null,
  ]);
  const calendarHref = (recordsPage: number, alertsPage: number) => {
    const url = new URLSearchParams(params);
    if (recordsPage > 1) url.set('pagina', String(recordsPage));
    if (alertsPage > 1) url.set('avisosPagina', String(alertsPage));
    return `${calendarRoute}?${url}`;
  };
  const last = Math.max(1, Math.ceil((records.count ?? 0) / pageSize));
  const noticesLast = Math.max(1, Math.ceil((notices.count ?? 0) / pageSize));
  const safePage = !records.error && records.count !== null ? Math.min(page, last) : page;
  const safeNoticesPage =
    !notices.error && notices.count !== null ? Math.min(noticesPage, noticesLast) : noticesPage;
  if (safePage !== page || safeNoticesPage !== noticesPage)
    redirect(calendarHref(safePage, safeNoticesPage));
  const noticeRows = notices.data?.flatMap(({ id, kind, entity_id, label, event_on }) =>
    id && kind && entity_id && label && event_on ? [{ id, kind, entity_id, label, event_on }] : [],
  );
  const query = calendarHref(page, noticesPage).split('?')[1];
  const listLink = new URLSearchParams(params);
  listLink.delete('visao');
  const gridLink = new URLSearchParams(params);
  gridLink.set('visao', 'calendario');
  const monthLink = new URLSearchParams(params);
  monthLink.delete('dia');
  return (
    <section className="stack">
      <PageHeader
        title="Calendário"
        description={formatPeriod(month)}
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar aos compromissos"
            title="Voltar aos compromissos"
          >
            <PrivateLink href={`/app/compromissos?${scope}`}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      <CalendarSync result={sync} />
      <nav className="page-actions" aria-label="Visualização dos compromissos">
        <Button asChild variant={mode === 'list' ? 'default' : 'outline'}>
          <PrivateLink
            href={`${calendarRoute}?${listLink}`}
            aria-current={mode === 'list' ? 'page' : undefined}
          >
            Lista
          </PrivateLink>
        </Button>
        <Button asChild variant={mode === 'calendar' ? 'default' : 'outline'}>
          <PrivateLink
            href={`${calendarRoute}?${gridLink}`}
            aria-current={mode === 'calendar' ? 'page' : undefined}
          >
            Calendário
          </PrivateLink>
        </Button>
      </nav>
      <form action={calendarRoute} className="collection-toolbar" aria-label="Filtrar vencimentos">
        {Array.from(params).map(
          ([key, value]) =>
            key !== 'situacao' &&
            key !== 'ocultar' && <input key={key} type="hidden" name={key} value={value} />,
        )}
        <VisibilityField />
        <label htmlFor="calendar-status">
          Situação
          <select
            key={status ?? ''}
            id="calendar-status"
            name="situacao"
            defaultValue={status ?? ''}
          >
            <option value="">Todas</option>
            {Object.entries(calendarStatuses).map(([value, label]) => (
              <option value={value} key={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button
          type="submit"
          variant="outline"
          size="icon"
          aria-label="Aplicar filtros"
          title="Aplicar filtros"
        >
          <Icon name="filter" />
        </Button>
        {date && (
          <Button asChild variant="outline">
            <PrivateLink href={`${calendarRoute}?${monthLink}`}>Limpar data</PrivateLink>
          </Button>
        )}
      </form>
      <ContentPanel title={date ? `Vencimentos de ${formatCivil(date)}` : 'Vencimentos'} flush>
        {records.error || records.count === null ? (
          <CollectionState state="error" />
        ) : (
          <CalendarResults
            rows={records.data}
            dayCounts={mode === 'calendar' ? (dayCounts?.data ?? null) : []}
            month={month}
            mode={mode}
            date={date}
            query={query}
            pagination={{
              page,
              pageSize,
              total: records.count,
              previousHref: page > 1 ? calendarHref(page - 1, noticesPage) : null,
              nextHref: page < last ? calendarHref(page + 1, noticesPage) : null,
            }}
          />
        )}
      </ContentPanel>
      <ContentPanel title="Avisos internos" flush>
        {notices.error || notices.count === null || noticeRows?.length !== notices.data?.length ? (
          <CollectionState state="error" />
        ) : !noticeRows?.length ? (
          <p className="collection-state" role="status">
            Nenhum aviso ativo.
          </p>
        ) : (
          <CalendarNotices
            notices={noticeRows}
            query={query}
            pagination={{
              page: noticesPage,
              pageSize,
              total: notices.count,
              previousHref: noticesPage > 1 ? calendarHref(page, noticesPage - 1) : null,
              nextHref: noticesPage < noticesLast ? calendarHref(page, noticesPage + 1) : null,
            }}
          />
        )}
      </ContentPanel>
    </section>
  );
}
