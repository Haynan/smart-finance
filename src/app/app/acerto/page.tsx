import { FormPanel } from '@/components/form-panel';
import { PaymentCollection } from './payment-collection';
import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { paymentStatusSchema } from '@/domain/money/payments';
import { incomePeriod, incomeSchema } from '@/domain/money/income';
import { anchoredMonth, TIME_ZONE } from '@/domain/dates/calendar';
import { civilDate, formatPeriod } from '@/domain/dates/civil';
import {
  monthlySettlementSchema,
  settlementLinesSchemas,
  type SettlementBlock,
} from '@/domain/monthly-settlement';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { openingSchema } from '@/domain/money/opening';
import { OpeningSummary } from '@/components/opening-summary';
import { OpeningProposal } from './opening-proposal';
import { OpeningDecision } from './opening-decision';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { parseResult } from '@/server/commands/result';
import { MonthlySettlementSummary } from './monthly-settlement-summary';
import { MonthlySettlementLines } from './monthly-settlement-lines';
import { settlementBasesQuery, settlementBlock, settlementPageNumber } from './settlement-query';
const rowsSchema = z.array(
  z.object({
    id: z.uuid(),
    amount: incomeSchema.shape.cents,
    paid_on: civilDate,
    bank_paid_on: civilDate.nullable(),
    status: paymentStatusSchema,
  }),
);

export default async function Settlement({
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
  const parsedPeriod = incomePeriod.safeParse(`${month}-01`);
  if (!parsedPeriod.success) {
    return (
      <section className="stack">
        <PageHeader title="Acerto do casal" />
        <p role="alert">Use o campo Período para selecionar uma competência válida.</p>
      </section>
    );
  }
  const period = parsedPeriod.data;
  const shell = shellQuery({ ...search, periodo: month });
  const block = settlementBlock(search.bases);
  const page = settlementPageNumber(search.pagina);
  const basesPage = settlementPageNumber(search.basesPagina);
  const href = (
    paymentsPage: number,
    linesPage: number,
    linesBlock: SettlementBlock,
    anchor = false,
  ) =>
    `/app/acerto?${shell}&pagina=${paymentsPage}${settlementBasesQuery(linesBlock, linesPage)}${anchor ? '#bases-do-acerto' : ''}`;
  const paymentQuery = `${shell}&pagina=${page}`;
  const paymentRows = client
    .from('payments_read')
    .select('id,amount,paid_on,bank_paid_on,status', { count: 'exact' })
    .eq('household_id', membership.household_id)
    .gte('posting_date', period);
  const monthRows =
    month === '9999-12'
      ? paymentRows.lte('posting_date', '9999-12-31')
      : paymentRows.lt('posting_date', anchoredMonth(period, 1));
  const [report, detailResult, people, payments, opening, closure] = await Promise.all([
    client.rpc('read_monthly_settlement', { p_period: period }),
    client.rpc('list_monthly_settlement_lines', {
      p_period: period,
      p_block: block,
      p_page: basesPage,
    }),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true)
      .order('member_order'),
    monthRows
      .order('posting_date', { ascending: false })
      .order('id')
      .range((page - 1) * 20, page * 20 - 1),
    client
      .from('opening_balances_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .neq('status', 'REVERSED')
      .maybeSingle(),
    client
      .from('period_closures')
      .select('reopened_at')
      .eq('household_id', membership.household_id)
      .eq('period', period)
      .maybeSingle(),
  ]);
  const periodStatus = closure.data
    ? closure.data.reopened_at
      ? ' · Reaberta'
      : ' · Fechada'
    : '';
  const parsedReport = parseResult(report.data, monthlySettlementSchema);
  const monthly =
    !report.error && parsedReport.ok && parsedReport.data.period === period
      ? parsedReport.data
      : null;
  const parsedDetails =
    block === 'CONFIRMED'
      ? parseResult(detailResult.data, settlementLinesSchemas.CONFIRMED)
      : block === 'FORECAST'
        ? parseResult(detailResult.data, settlementLinesSchemas.FORECAST)
        : parseResult(detailResult.data, settlementLinesSchemas.PROVISIONAL);
  const details =
    !detailResult.error && parsedDetails.ok && parsedDetails.data.page === basesPage
      ? parsedDetails.data
      : null;
  const [first, second] =
    monthly?.members.map(
      (id) => people.data?.find((person) => person.id === id)?.profiles.display_name,
    ) ?? [];
  const names: [string, string] | null =
    !people.error && people.data?.length === 2 && first != null && second != null
      ? [first, second]
      : null;
  const last = Math.max(1, Math.ceil((payments.count ?? 0) / 20));
  const lastBasesPage = details
    ? Math.max(1, Math.ceil(details.total / details.pageSize))
    : basesPage;
  const validPage = !payments.error && payments.count !== null ? Math.min(page, last) : page;
  const validBasesPage = Math.min(basesPage, lastBasesPage);
  if (validPage !== page || validBasesPage !== basesPage)
    redirect(href(validPage, validBasesPage, block, validBasesPage !== basesPage));
  const rows = rowsSchema.safeParse(payments.data);
  const initial = opening.data
    ? openingSchema.safeParse({
        id: opening.data.id,
        date: opening.data.date,
        postingDate: opening.data.posting_date,
        credits: [opening.data.credit_a, opening.data.credit_b],
        members: [opening.data.member_a, opening.data.member_b],
        proposedBy: opening.data.proposed_by,
        acceptedBy: opening.data.accepted_by,
        status: opening.data.status,
        version: opening.data.version,
      })
    : null;
  const openingNames = (
    initial?.success
      ? initial.data.members.map(
          (id) =>
            people.data?.find((m) => m.id === id)?.profiles.display_name ??
            'Integrante não disponível',
        )
      : people.data?.map((m) => m.profiles.display_name)
  ) as [string, string];
  return (
    <section className="stack">
      <PageHeader
        title="Acerto do casal"
        description={`Competência ${formatPeriod(month)}${periodStatus}`}
        actions={
          <>
            <Link className="action-link" href={`/app/acerto/reembolsos?${shell}`}>
              Reembolsos
            </Link>
            <Link className="action-link" href={`/app/acerto/fechamento?${shell}`}>
              Fechamento da competência
            </Link>
            <Link className="action-link" href={`/app/lancamentos?${shell}`}>
              Consultar movimentos de caixa
            </Link>
          </>
        }
      />

      {monthly && names ? (
        <MonthlySettlementSummary data={monthly} names={names} shell={shell} />
      ) : (
        <CollectionState state="error" />
      )}

      <MonthlySettlementLines
        block={block}
        data={details}
        names={names}
        links={{
          filters: {
            CONFIRMED: href(page, 1, 'CONFIRMED', true),
            FORECAST: href(page, 1, 'FORECAST', true),
            PROVISIONAL: href(page, 1, 'PROVISIONAL', true),
          },
          previous: basesPage > 1 ? href(page, basesPage - 1, block, true) : null,
          next: basesPage < lastBasesPage ? href(page, basesPage + 1, block, true) : null,
        }}
        shell={shell}
        paymentQuery={`${paymentQuery}&origem=bases${settlementBasesQuery(block, basesPage)}`}
      />
      <FormPanel
        title={`Saldo inicial e decisões${initial?.success && initial.data.status === 'PENDING' ? ' · aguardando aceite' : ''}`}
        defaultOpen={Boolean(
          opening.error ||
          people.error ||
          people.data?.length !== 2 ||
          (opening.data && !initial?.success) ||
          (initial?.success && initial.data.status === 'PENDING'),
        )}
      >
        {opening.error ||
        people.error ||
        people.data?.length !== 2 ||
        (opening.data && !initial?.success) ? (
          <CollectionState state="error" />
        ) : initial?.success ? (
          <section>
            <OpeningSummary
              value={initial.data}
              status={initial.data.status}
              names={openingNames}
            />
            <p>
              Proposto por{' '}
              {people.data.find((m) => m.id === initial.data.proposedBy)?.profiles.display_name ??
                'Integrante não disponível'}
              .
              {initial.data.acceptedBy &&
                ` Aceito por ${people.data.find((m) => m.id === initial.data.acceptedBy)?.profiles.display_name ?? 'Integrante não disponível'}.`}
            </p>
            {initial.data.status === 'PENDING' &&
              initial.data.proposedBy !== membership.member_id && (
                <OpeningDecision
                  key={`${initial.data.id}:${initial.data.version}:ACCEPT`}
                  mode="ACCEPT"
                  entry={initial.data}
                  names={openingNames}
                />
              )}
            <OpeningDecision
              key={`${initial.data.id}:${initial.data.version}:REVERSE`}
              mode="REVERSE"
              entry={initial.data}
              names={openingNames}
            />
          </section>
        ) : (
          <OpeningProposal names={openingNames} />
        )}
        <Link className="action-link" href={`/app/configuracoes?tipo=opening.propose&${shell}`}>
          Histórico do saldo inicial
        </Link>{' '}
      </FormPanel>
      <ContentPanel title="Pagamentos registrados" flush>
        {payments.error || payments.count === null || !rows.success ? (
          <CollectionState state="error" />
        ) : !rows.data.length ? (
          <CollectionState state="empty" />
        ) : (
          <>
            <PaymentCollection
              rows={rows.data.map(({ bank_paid_on, paid_on, ...row }) => ({
                ...row,
                paid_on: bank_paid_on ?? paid_on,
              }))}
              shell={paymentQuery}
              pagination={{
                page,
                total: payments.count,
                pageSize: 20,
                previousHref: page > 1 ? href(page - 1, basesPage, block) : null,
                nextHref: page < last ? href(page + 1, basesPage, block) : null,
              }}
            />
          </>
        )}
      </ContentPanel>
    </section>
  );
}
