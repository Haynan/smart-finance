import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { civilDate, formatCivil, formatPeriod } from '@/domain/dates/civil';
import { incomePeriod, incomeSchema } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { thirdPartyCardPreviewSchema } from '@/domain/third-party-card';
import { privatePage } from '@/server/auth/access';
import { LoanPagination, loanPageSize, readLoanPage } from '../../loan-pagination';
import { CardSchedule, CardTerms, schedules, thirdPartyCardRoute } from '../card-summary';

const cents = incomeSchema.shape.cents;
const cardRow = z.object({
  id: z.uuid(),
  creditor_name: z.string().min(1),
  next_due_date: civilDate.nullable(),
  open_cents: cents,
  remaining_installments: z.number().int().nonnegative(),
  agreement_status: z.enum(['OPEN', 'SETTLED', 'FORGIVEN', 'CANCELLED']),
  agreement_version: z.number().int().positive(),
  preview: thirdPartyCardPreviewSchema,
});
const installments = z.array(
  z.object({
    obligation_id: z.uuid(),
    sequence: z.number().int().positive(),
    period: incomePeriod,
    due_date: civilDate,
    total_cents: cents,
    paid_cents: cents.nullable(),
    open_cents: cents.nullable(),
    adjusted_cents: cents.nullable(),
    agreement_version: z.number().int().positive().nullable(),
  }),
);

export default async function ThirdPartyCardDetail({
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
  const purchasePage = readLoanPage(search.compraPagina);
  const repaymentPage = readLoanPage(search.reembolsoPagina);
  const listPage = readLoanPage(search.pagina);
  const listQuery = new URLSearchParams(shell);
  if (listPage > 1) listQuery.set('pagina', String(listPage));
  const listHref = thirdPartyCardRoute + (listQuery.size ? '?' + listQuery.toString() : '');
  const href = (purchase: number, repayment: number) => {
    const query = new URLSearchParams(listQuery);
    if (purchase > 1) query.set('compraPagina', String(purchase));
    if (repayment > 1) query.set('reembolsoPagina', String(repayment));
    return `${thirdPartyCardRoute}/${id}${query.size ? '?' + query.toString() : ''}`;
  };

  function readSchedule(kind: 'ACQUISITION' | 'REPAYMENT', page: number) {
    return client
      .from('third_party_card_installments_read')
      .select(
        'obligation_id,sequence,period,due_date,total_cents,adjusted_cents,paid_cents,open_cents,agreement_version',
        {
          count: 'exact',
        },
      )
      .eq('household_id', membership.household_id)
      .eq('card_id', id)
      .eq('plan_kind', kind)
      .order('agreement_version')
      .order('sequence')
      .range((page - 1) * loanPageSize, page * loanPageSize - 1);
  }
  const [terms, purchase, repayment, people] = await Promise.all([
    client
      .from('third_party_cards_read')
      .select(
        'id,creditor_name,next_due_date,open_cents,remaining_installments,agreement_status,agreement_version,preview',
      )
      .eq('household_id', membership.household_id)
      .eq('id', id)
      .maybeSingle(),
    readSchedule('ACQUISITION', purchasePage),
    readSchedule('REPAYMENT', repaymentPage),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id),
  ]);
  if (!terms.error && !terms.data) notFound();
  const card = cardRow.safeParse(terms.data);
  const today = new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short',
    timeZone: TIME_ZONE,
  }).format(new Date());
  const due = card.data?.next_due_date;
  const agreement = card.data?.agreement_status;
  const status =
    agreement === 'FORGIVEN'
      ? 'Perdoada'
      : agreement === 'CANCELLED'
        ? 'Cancelada'
        : agreement === 'SETTLED'
          ? 'Quitada'
          : due && due < today
            ? 'Atrasada'
            : 'Em aberto';
  const preview = card.data?.preview;
  const category = preview
    ? await client
        .from('categories_read')
        .select('name')
        .eq('household_id', membership.household_id)
        .eq('id', preview.payload.categoryId)
        .maybeSingle()
    : null;
  const names = preview?.members.map(
    (memberId) => people.data?.find(({ id }) => id === memberId)?.profiles.display_name,
  );
  const displayNames: [string, string] = [
    names?.[0] ?? 'Integrante A',
    names?.[1] ?? 'Integrante B',
  ];
  const purchaseLast = Math.max(1, Math.ceil((purchase.count ?? 0) / loanPageSize));
  const repaymentLast = Math.max(1, Math.ceil((repayment.count ?? 0) / loanPageSize));
  if (
    card.success &&
    !purchase.error &&
    !repayment.error &&
    (purchasePage > purchaseLast || repaymentPage > repaymentLast)
  )
    redirect(href(Math.min(purchasePage, purchaseLast), Math.min(repaymentPage, repaymentLast)));

  function renderSchedule(kind: 'acquisition' | 'repayment') {
    if (!preview || !card.success) return null;
    const acquisition = kind === 'acquisition';
    const response = acquisition ? purchase : repayment;
    const page = acquisition ? purchasePage : repaymentPage;
    const last = acquisition ? purchaseLast : repaymentLast;
    const rows = installments.safeParse(response.data);
    return (
      <CardSchedule kind={kind} plan={preview[kind]} names={displayNames}>
        {response.error || response.count === null || !rows.success ? (
          <CollectionState state="error" />
        ) : (
          <>
            {!acquisition && card.data.agreement_version > 1 && (
              <p>
                O total e os vencimentos acima registram o acordo original. A lista inclui as
                parcelas revisadas.
              </p>
            )}
            <ol className="grid gap-3" aria-label={schedules[kind].installments}>
              {rows.data.map((row) => (
                <li className="stack min-w-0 border-b pb-3 last:border-0" key={row.obligation_id}>
                  <PrivateLink
                    className="action-link"
                    href={`/app/compromissos/${row.obligation_id}${shell ? '?' + shell : ''}`}
                  >
                    {row.agreement_version && row.agreement_version > 1
                      ? `Parcela ${row.sequence} · Acordo ${row.agreement_version}`
                      : `Parcela ${row.sequence} de ${preview[kind].installments.length}`}
                  </PrivateLink>
                  <p>
                    Competência {formatPeriod(row.period.slice(0, 7))} · Vencimento{' '}
                    {formatCivil(row.due_date)}
                  </p>
                  <dl className="summary-grid">
                    <div>
                      <dt>Valor da parcela</dt>
                      <dd>
                        <MoneyValue cents={row.total_cents} />
                      </dd>
                    </div>
                    {!acquisition && (
                      <>
                        <div>
                          <dt>Valor pago</dt>
                          <dd>
                            <MoneyValue cents={row.paid_cents} />
                          </dd>
                        </div>
                        {row.adjusted_cents !== null && row.adjusted_cents !== row.total_cents && (
                          <div>
                            <dt>Devido após ajustes</dt>
                            <dd>
                              <MoneyValue cents={row.adjusted_cents} />
                            </dd>
                          </div>
                        )}
                        <div>
                          <dt>Saldo a reembolsar</dt>
                          <dd>
                            <MoneyValue cents={row.open_cents} />
                          </dd>
                        </div>
                      </>
                    )}
                  </dl>
                  {!acquisition && row.open_cents && row.open_cents !== '0' && (
                    <PrivateLink
                      className="action-link !inline-flex min-h-11 items-center justify-self-start"
                      href={`/app/conciliacao/${row.obligation_id}?${shellQuery({ ...search, periodo: row.period.slice(0, 7) })}`}
                    >
                      Conferir pagamentos
                    </PrivateLink>
                  )}
                </li>
              ))}
            </ol>
            <LoanPagination
              page={page}
              last={last}
              href={(number) =>
                acquisition ? href(number, repaymentPage) : href(purchasePage, number)
              }
              label={`Páginas · ${schedules[kind].installments}`}
            />
          </>
        )}
      </CardSchedule>
    );
  }

  return (
    <section className="stack">
      <PageHeader
        title="Compra no cartão de terceiro"
        actions={
          <>
            <Button
              asChild
              size="icon"
              variant="outline"
              aria-label="Voltar aos cartões de terceiros"
              title="Voltar aos cartões de terceiros"
            >
              <PrivateLink href={listHref}>
                <Icon name="arrow-left" />
              </PrivateLink>
            </Button>
            <Button asChild variant="outline">
              <PrivateLink
                href={`/app/compromissos/terceiros/acordos/${id}${shell ? '?' + shell : ''}`}
              >
                Acordos e histórico
              </PrivateLink>
            </Button>
          </>
        }
      />
      {terms.error || !card.success || !preview ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ContentPanel title="Detalhes da compra">
            <div className="stack">
              <CardTerms
                preview={preview}
                creditorName={card.data.creditor_name}
                categoryName={category?.data?.name ?? 'Não disponível'}
              />
              <dl className="summary-grid">
                <div>
                  <dt>Situação da dívida</dt>
                  <dd>{status}</dd>
                </div>
                <div>
                  <dt>Versão do acordo</dt>
                  <dd>{card.data.agreement_version}</dd>
                </div>
                <div>
                  <dt>Saldo a reembolsar</dt>
                  <dd>
                    <MoneyValue cents={card.data.open_cents} />
                  </dd>
                </div>
                <div>
                  <dt>Reembolsos restantes</dt>
                  <dd>{card.data.remaining_installments}</dd>
                </div>
              </dl>
            </div>
          </ContentPanel>
          {renderSchedule('acquisition')}
          {renderSchedule('repayment')}
        </>
      )}
    </section>
  );
}
