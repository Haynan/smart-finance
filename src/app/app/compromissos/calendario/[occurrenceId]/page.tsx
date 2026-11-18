import { notFound } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { calendarPage, calendarQuery, calendarRoute } from '../calendar-query';
import { CalendarAmount, CalendarPaymentStatus } from '../calendar-results';
import { CalendarSync, readCalendarSync } from '../calendar-sync';
import { PaymentReportForm } from './payment-report-form';

export default async function CalendarOccurrence({
  params,
  searchParams,
}: {
  params: Promise<{ occurrenceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { occurrenceId } = await params;
  if (!z.uuid().safeParse(occurrenceId).success) notFound();
  const household = membership.household_id;
  const [result, sync, search] = await Promise.all([
    client
      .from('calendar_occurrences_read')
      .select(
        'id,description,recurrence_id,obligation_id,period,due_date,expected_cents,estimated_cents,calendar_payment_status,paid_cents,reported_paid_on,reported_cents,reported_version,reported_payment_id,version',
      )
      .eq('household_id', household)
      .eq('id', occurrenceId)
      .maybeSingle(),
    readCalendarSync(client, household),
    searchParams,
  ]);
  if (!result.error && !result.data) notFound();
  const row = result.data;
  const selected = incomePeriod.safeParse(
    typeof search.periodo === 'string' ? `${search.periodo}-01` : '',
  );
  const fallback = row?.due_date.slice(0, 7) ?? '';
  const month = selected.success ? selected.data.slice(0, 7) : fallback;
  const { params: query } = calendarQuery(search, month);
  const scope = shellQuery({ ...search, periodo: row?.period.slice(0, 7) });
  const page = calendarPage(search.pagina);
  const noticesPage = calendarPage(search.avisosPagina);
  if (page > 1) query.set('pagina', String(page));
  if (noticesPage > 1) query.set('avisosPagina', String(noticesPage));
  const paid = row?.paid_cents && row.paid_cents !== '0' ? row.paid_cents : null;
  const difference = paid && row?.expected_cents ? BigInt(row.expected_cents) - BigInt(paid) : null;
  return (
    <section className="stack">
      <PageHeader
        title={row?.description ?? 'Detalhe da ocorrência'}
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar ao calendário"
            title="Voltar ao calendário"
          >
            <PrivateLink href={`${calendarRoute}?${query}`}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      <CalendarSync result={sync} />
      {result.error || !row ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ContentPanel title="Vencimento">
            <dl className="summary-grid">
              <div>
                <dt>Data de vencimento</dt>
                <dd>{formatCivil(row.due_date)}</dd>
              </div>
              <div>
                <dt>Competência</dt>
                <dd>{formatPeriod(row.period.slice(0, 7))}</dd>
              </div>
              <CalendarAmount row={row} />
              <div>
                <dt>Situação</dt>
                <dd>
                  <CalendarPaymentStatus row={row} />
                </dd>
              </div>
              {paid && (
                <div>
                  <dt>Valor pago confirmado</dt>
                  <dd>
                    <MoneyValue cents={paid} />
                  </dd>
                </div>
              )}
              {difference !== null && difference > 0n && (
                <div>
                  <dt>Saldo a conciliar</dt>
                  <dd>
                    <MoneyValue cents={difference.toString()} />
                  </dd>
                </div>
              )}
              {row.reported_paid_on && (
                <>
                  <div>
                    <dt>Data informada</dt>
                    <dd>{formatCivil(row.reported_paid_on)}</dd>
                  </div>
                  <div>
                    <dt>Pagamento informado</dt>
                    <dd>
                      <MoneyValue cents={row.reported_cents} />
                    </dd>
                  </div>
                </>
              )}
            </dl>
            <div className="page-actions mt-4">
              <Button asChild variant="outline">
                <PrivateLink href={`/app/compromissos/recorrencias/${row.recurrence_id}?${scope}`}>
                  Ver recorrência
                </PrivateLink>
              </Button>
              {row.obligation_id && (
                <Button asChild variant="outline">
                  <PrivateLink href={`/app/compromissos/${row.obligation_id}?${scope}`}>
                    Ver compromisso
                  </PrivateLink>
                </Button>
              )}
              {row.reported_payment_id && (
                <Button asChild variant="outline">
                  <PrivateLink href={`/app/acerto/pagamentos/${row.reported_payment_id}?${scope}`}>
                    Ver pagamento conciliado
                  </PrivateLink>
                </Button>
              )}
              {row.obligation_id && row.calendar_payment_status !== 'SETTLED' && (
                <Button asChild variant="outline">
                  <PrivateLink href={`/app/conciliacao/${row.obligation_id}?${scope}`}>
                    Conferir pagamentos
                  </PrivateLink>
                </Button>
              )}
            </div>
          </ContentPanel>
          {row.calendar_payment_status !== 'SETTLED' && (
            <ContentPanel title="Informe de pagamento">
              <PaymentReportForm
                id={occurrenceId}
                version={row.version}
                hasReport={row.reported_cents !== null}
              />
            </ContentPanel>
          )}
        </>
      )}
    </section>
  );
}
