import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { recurrenceSchema } from '@/domain/recurrences';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { ChargeCollection } from '../collections';
import { RecurrenceSummary, recurrenceRoute } from '../recurrence-summary';
import { ChargeForm } from './charge-form';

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
  const listPage =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina) ? search.pagina : '1';
  const page =
    typeof search.cobrancasPagina === 'string' && /^[1-9]\d{0,4}$/.test(search.cobrancasPagina)
      ? Number(search.cobrancasPagina)
      : 1;
  const [record, catalog] = await Promise.all([
    client
      .from('recurrences_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .eq('id', id)
      .maybeSingle(),
    readManualCatalog(client, membership.household_id),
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
  const selected = incomePeriod.safeParse(`${search.periodo}-01`);
  const defaultChargePeriod = (
    parsed.success && selected.success && selected.data >= parsed.data.firstPeriod
      ? selected.data
      : row?.first_period
  )?.slice(0, 7);
  const pageSize = 20;
  const charges =
    parsed.success && parsed.data.kind === 'VARIABLE'
      ? await client
          .from('recurrence_charges_read')
          .select('period,cents', { count: 'exact' })
          .eq('household_id', membership.household_id)
          .eq('recurrence_id', id)
          .order('period', { ascending: false })
          .range((page - 1) * pageSize, page * pageSize - 1)
      : null;
  const rows = charges?.data?.flatMap(({ period, cents }) =>
    period && cents ? [{ id: period, period, cents }] : [],
  );
  const last = Math.max(1, Math.ceil((charges?.count ?? 0) / pageSize));
  const href = (number: number) =>
    `${recurrenceRoute}/${id}?${shell}&pagina=${listPage}&cobrancasPagina=${number}`;
  if (charges && !charges.error && charges.count !== null && page > last) redirect(href(last));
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
        <ContentPanel>
          <RecurrenceSummary value={parsed.data} catalog={catalog} />
        </ContentPanel>
      )}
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
                  previousHref: page > 1 ? href(page - 1) : null,
                  nextHref: page < last ? href(page + 1) : null,
                }}
              />
            )}
          </ContentPanel>
          {defaultChargePeriod && row?.version && !charges.error && (
            <ContentPanel title="Cobrança variável">
              <ChargeForm id={id} period={defaultChargePeriod} version={row.version} />
            </ContentPanel>
          )}
        </>
      )}
    </section>
  );
}
