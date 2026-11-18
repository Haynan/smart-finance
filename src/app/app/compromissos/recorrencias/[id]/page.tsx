import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { civilDate, formatCivil, formatPeriod } from '@/domain/dates/civil';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { recurrenceSchema } from '@/domain/recurrences';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { ChargeCollection } from '../collections';
import { RecurrenceSummary, recurrenceRoute } from '../recurrence-summary';
import { ChargeForm } from './charge-form';
import { OccurrenceCollection } from './occurrences';
import { RevisionForm } from './revision-form';

function pageNumber(value: string | string[] | undefined) {
  return typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value) ? Number(value) : 1;
}

export default async function RecurrenceDetail({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const search = await searchParams;
  const shell = shellQuery(search);
  const listPage = pageNumber(search.pagina);
  const page = pageNumber(search.cobrancasPagina);
  const occurrencePage = pageNumber(search.ocorrenciasPagina);
  const pageSize = 20;
  const household = membership.household_id;
  const [record, catalog, occurrences] = await Promise.all([
    client
      .from('recurrences_read')
      .select('*')
      .eq('household_id', household)
      .eq('id', id)
      .maybeSingle(),
    readManualCatalog(client, household),
    client
      .from('recurrence_occurrences_read')
      .select(
        'id,period,due_date,original_due_date,original_amount_cents,regular_cents,estimated_cents,charge_cents,expected_cents,paid_cents,obligation_id,payment_status,overdue,responsibility_status',
        { count: 'exact' },
      )
      .eq('household_id', household)
      .eq('recurrence_id', id)
      .order('sequence')
      .range((occurrencePage - 1) * pageSize, occurrencePage * pageSize - 1),
  ]);
  if (!record.error && !record.data) notFound();
  const row = record.data;
  const parsed = recurrenceSchema.safeParse(
    row && {
      description: row.description,
      kind: row.kind,
      categoryId: row.category_id,
      beneficiary: row.beneficiary,
      accountId: row.account_id,
      operationalPayerId: row.operational_payer_id,
      expenseOwnerId: row.expense_owner_id,
      firstPeriod: row.first_period,
      firstDueDate: row.first_due_date,
      intervalMonths: row.interval_months,
      occurrenceCount: row.occurrence_count,
      endPeriod: row.end_period,
      regularCents: row.regular_cents,
      estimatedCents: row.estimated_cents,
      adjustmentIndex: row.adjustment_index,
      adjustmentIntervalMonths: row.adjustment_interval_months,
      adjustmentEvidence: row.adjustment_evidence,
      reviewMonth: row.review_month,
      reviewDate: row.review_date,
      reminderDays: row.reminder_days,
      responsibility: row.responsibility,
    },
  );
  const selected = incomePeriod.safeParse(
    typeof search.periodo === 'string' ? `${search.periodo}-01` : '',
  );
  const defaultPeriod = parsed.success
    ? (selected.success && selected.data >= parsed.data.firstPeriod
        ? selected.data
        : parsed.data.firstPeriod
      ).slice(0, 7)
    : null;
  const finalPeriod = incomePeriod.safeParse(row?.final_period);
  const finalDueDate = civilDate.safeParse(row?.final_due_date);
  const charges =
    parsed.success && parsed.data.kind === 'VARIABLE'
      ? await client
          .from('recurrence_charges_read')
          .select('period,cents', { count: 'exact' })
          .eq('household_id', household)
          .eq('recurrence_id', id)
          .order('period', { ascending: false })
          .range((page - 1) * pageSize, page * pageSize - 1)
      : null;
  const rows = charges?.data?.flatMap(({ period, cents }) =>
    period && cents ? [{ id: period, period, cents }] : [],
  );
  const last = Math.max(1, Math.ceil((charges?.count ?? 0) / pageSize));
  const occurrenceLast = Math.max(1, Math.ceil((occurrences.count ?? 0) / pageSize));
  const href = (chargeNumber: number, occurrenceNumber: number) =>
    `${recurrenceRoute}/${id}?${shell}&pagina=${listPage}&cobrancasPagina=${chargeNumber}&ocorrenciasPagina=${occurrenceNumber}`;
  const validChargePage =
    charges && !charges.error && charges.count !== null ? Math.min(page, last) : page;
  const validOccurrencePage =
    !occurrences.error && occurrences.count !== null
      ? Math.min(occurrencePage, occurrenceLast)
      : occurrencePage;
  if (validChargePage !== page || validOccurrencePage !== occurrencePage)
    redirect(href(validChargePage, validOccurrencePage));
  return (
    <section className="stack">
      <PageHeader
        title={parsed.success ? parsed.data.description : 'Detalhe da recorrência'}
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar às recorrências"
            title="Voltar às recorrências"
          >
            <PrivateLink href={`${recurrenceRoute}?${shell}&pagina=${listPage}`}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {record.error || !catalog || !parsed.success || !row?.version ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ContentPanel>
            <RecurrenceSummary value={parsed.data} catalog={catalog} />
          </ContentPanel>
          {defaultPeriod && (
            <ContentPanel title="Revisar recorrência">
              <RevisionForm
                id={id}
                period={defaultPeriod}
                recurrenceKind={parsed.data.kind}
                policyMode={parsed.data.responsibility.mode}
                names={[catalog.members[0].name, catalog.members[1].name]}
              />
            </ContentPanel>
          )}
        </>
      )}
      <ContentPanel
        title="Ocorrências"
        description={
          finalPeriod.success ? (
            <>
              Fim da geração em {formatPeriod(finalPeriod.data.slice(0, 7))}
              {finalDueDate.success &&
                ` · Último vencimento previsto em ${formatCivil(finalDueDate.data)}`}
            </>
          ) : undefined
        }
        flush
      >
        {occurrences.error || occurrences.count === null ? (
          <CollectionState state="error" />
        ) : !occurrences.data.length ? (
          <p className="collection-state" role="status">
            Nenhuma ocorrência gerada.
          </p>
        ) : (
          <OccurrenceCollection
            rows={occurrences.data}
            shell={shell}
            pagination={{
              page: occurrencePage,
              pageSize,
              total: occurrences.count,
              previousHref: occurrencePage > 1 ? href(page, occurrencePage - 1) : null,
              nextHref: occurrencePage < occurrenceLast ? href(page, occurrencePage + 1) : null,
            }}
          />
        )}
      </ContentPanel>
      {charges && (
        <>
          <ContentPanel title="Cobranças por competência" flush>
            {charges.error || charges.count === null || rows?.length !== charges.data?.length ? (
              <CollectionState state="error" />
            ) : !rows?.length ? (
              <p className="collection-state" role="status">
                Nenhuma cobrança registrada.
              </p>
            ) : (
              <ChargeCollection
                rows={rows}
                pagination={{
                  page,
                  pageSize,
                  total: charges.count,
                  previousHref: page > 1 ? href(page - 1, occurrencePage) : null,
                  nextHref: page < last ? href(page + 1, occurrencePage) : null,
                }}
              />
            )}
          </ContentPanel>
          {defaultPeriod && row?.version && !charges.error && (
            <ContentPanel title="Cobrança variável">
              <ChargeForm id={id} period={defaultPeriod} version={row.version} />
            </ContentPanel>
          )}
        </>
      )}
    </section>
  );
}
