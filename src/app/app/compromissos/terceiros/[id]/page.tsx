import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { cashLoanPreviewSchema } from '@/domain/cash-loans';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { civilDate, formatCivil, formatPeriod } from '@/domain/dates/civil';
import { incomePeriod, incomeSchema } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { CashLoanTerms, cashLoanRoute } from '../cash-loan-summary';
import { LoanPagination, loanPageSize, readLoanPage } from '../loan-pagination';

const cents = incomeSchema.shape.cents;
const loanRow = z.object({
  id: z.uuid(),
  description: z.string().min(1),
  creditor_name: z.string().min(1),
  next_due_date: civilDate.nullable(),
  open_cents: cents,
  remaining_installments: z.number().int().nonnegative(),
  agreement_status: z.enum(['OPEN', 'SETTLED', 'FORGIVEN', 'CANCELLED']),
  agreement_version: z.number().int().positive(),
  preview: cashLoanPreviewSchema,
});
const installmentRows = z.array(
  z.object({
    obligation_id: z.uuid(),
    sequence: z.number().int().positive(),
    period: incomePeriod,
    due_date: civilDate,
    total_cents: cents,
    paid_cents: cents,
    open_cents: cents,
    adjusted_cents: cents,
    agreement_version: z.number().int().positive(),
  }),
);

export default async function CashLoanDetail({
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
  const listPage = readLoanPage(search.pagina);
  const page = readLoanPage(search.parcelasPagina);
  const suffix = shell ? '?' + shell : '';
  const listQuery = new URLSearchParams(shell);
  if (listPage > 1) listQuery.set('pagina', String(listPage));
  const listHref = cashLoanRoute + (listQuery.size ? '?' + listQuery.toString() : '');
  const href = (number: number) => {
    const query = new URLSearchParams(listQuery);
    if (number > 1) query.set('parcelasPagina', String(number));
    return `${cashLoanRoute}/${id}${query.size ? '?' + query.toString() : ''}`;
  };
  const [terms, installments, people] = await Promise.all([
    client
      .from('cash_loans_read')
      .select(
        'id,description,creditor_name,next_due_date,open_cents,remaining_installments,agreement_status,agreement_version,preview',
      )
      .eq('household_id', membership.household_id)
      .eq('id', id)
      .maybeSingle(),
    client
      .from('cash_loan_installments_read')
      .select(
        'obligation_id,sequence,period,due_date,total_cents,adjusted_cents,paid_cents,open_cents,agreement_version',
        {
          count: 'exact',
        },
      )
      .eq('household_id', membership.household_id)
      .eq('loan_id', id)
      .order('agreement_version')
      .order('sequence')
      .range((page - 1) * loanPageSize, page * loanPageSize - 1),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id),
  ]);
  if (!terms.error && !terms.data) notFound();
  const loan = loanRow.safeParse(terms.data);
  const rows = installmentRows.safeParse(installments.data);
  const last = Math.max(1, Math.ceil((installments.count ?? 0) / loanPageSize));
  if (loan.success && !installments.error && installments.count !== null && page > last)
    redirect(href(last));
  const preview = loan.data?.preview;
  const names = preview?.approval.members.map(
    (memberId) => people.data?.find(({ id }) => id === memberId)?.profiles.display_name,
  );
  const today = new Intl.DateTimeFormat('sv-SE', {
    dateStyle: 'short',
    timeZone: TIME_ZONE,
  }).format(new Date());
  const due = loan.data?.next_due_date;
  const agreement = loan.data?.agreement_status;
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
  return (
    <section className="stack">
      <PageHeader
        title="Empréstimo em dinheiro"
        actions={
          <>
            <Button
              asChild
              size="icon"
              variant="outline"
              aria-label="Voltar aos compromissos com terceiros"
              title="Voltar aos compromissos com terceiros"
            >
              <PrivateLink href={listHref}>
                <Icon name="arrow-left" />
              </PrivateLink>
            </Button>
            <Button asChild variant="outline">
              <PrivateLink href={`${cashLoanRoute}/acordos/${id}${suffix}`}>
                Acordos e histórico
              </PrivateLink>
            </Button>
          </>
        }
      />
      {terms.error || !loan.success || !preview ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ContentPanel title="Saldo do empréstimo">
            <dl className="summary-grid">
              <div>
                <dt>Situação da dívida</dt>
                <dd>{status}</dd>
              </div>
              <div>
                <dt>Versão do acordo</dt>
                <dd>{loan.data.agreement_version}</dd>
              </div>
              <div>
                <dt>Saldo em aberto</dt>
                <dd>
                  <MoneyValue cents={loan.data.open_cents} />
                </dd>
              </div>
              <div>
                <dt>Parcelas restantes</dt>
                <dd>{loan.data.remaining_installments}</dd>
              </div>
              {loan.data.next_due_date && (
                <div>
                  <dt>Próximo vencimento</dt>
                  <dd>{formatCivil(loan.data.next_due_date)}</dd>
                </div>
              )}
            </dl>
          </ContentPanel>
          <ContentPanel
            title={
              loan.data.agreement_version > 1
                ? 'Termos iniciais do empréstimo'
                : 'Termos do empréstimo'
            }
          >
            <div className="stack">
              <CashLoanTerms
                preview={preview}
                names={[names?.[0] ?? 'Integrante A', names?.[1] ?? 'Integrante B']}
                registered
                creditorName={loan.data.creditor_name}
              />
              {preview.receipt && (
                <PrivateLink
                  className="action-link"
                  href={`/app/lancamentos/${preview.receipt.id}${suffix}`}
                >
                  Ver entrada vinculada
                </PrivateLink>
              )}
            </div>
          </ContentPanel>
          <ContentPanel title="Parcelas">
            {installments.error || installments.count === null || !rows.success ? (
              <CollectionState state="error" />
            ) : (
              <div className="stack">
                <ol className="grid gap-3" aria-label="Parcelas">
                  {rows.data.map((item) => (
                    <li
                      key={item.obligation_id}
                      className="stack min-w-0 border-b pb-3 last:border-0"
                    >
                      <PrivateLink
                        className="action-link"
                        href={`/app/compromissos/${item.obligation_id}${suffix}`}
                      >
                        {item.agreement_version === 1
                          ? `Parcela ${item.sequence} de ${preview.installments.length}`
                          : `Parcela ${item.sequence} · Acordo ${item.agreement_version}`}
                      </PrivateLink>
                      <p>
                        Competência {formatPeriod(item.period.slice(0, 7))} · Vencimento{' '}
                        {formatCivil(item.due_date)}
                      </p>
                      <dl className="summary-grid">
                        <div>
                          <dt>Valor da parcela</dt>
                          <dd>
                            <MoneyValue cents={item.total_cents} />
                          </dd>
                        </div>
                        <div>
                          <dt>Valor pago</dt>
                          <dd>
                            <MoneyValue cents={item.paid_cents} />
                          </dd>
                        </div>
                        {item.adjusted_cents !== item.total_cents && (
                          <div>
                            <dt>Devido após ajustes</dt>
                            <dd>
                              <MoneyValue cents={item.adjusted_cents} />
                            </dd>
                          </div>
                        )}
                        <div>
                          <dt>Saldo em aberto</dt>
                          <dd>
                            <MoneyValue cents={item.open_cents} />
                          </dd>
                        </div>
                      </dl>
                      {item.open_cents !== '0' && (
                        <PrivateLink
                          className="action-link !inline-flex min-h-11 items-center justify-self-start"
                          href={`/app/conciliacao/${item.obligation_id}?${shellQuery({ ...search, periodo: item.period.slice(0, 7) })}`}
                        >
                          Conferir pagamentos
                        </PrivateLink>
                      )}
                    </li>
                  ))}
                </ol>
                <LoanPagination page={page} last={last} href={href} label="Páginas de parcelas" />
              </div>
            )}
          </ContentPanel>
        </>
      )}
    </section>
  );
}
