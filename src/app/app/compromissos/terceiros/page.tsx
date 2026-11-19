import { redirect } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { civilDate, formatCivil } from '@/domain/dates/civil';
import { incomeSchema } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { cashLoanRoute } from './cash-loan-summary';
import { LoanPagination, loanPageSize, readLoanPage } from './loan-pagination';
import { thirdPartyCardRoute } from './cartoes/card-summary';

const loans = z.array(
  z.object({
    id: z.uuid(),
    description: z.string().min(1),
    creditor_name: z.string().min(1),
    next_due_date: civilDate.nullable(),
    last_due_date: civilDate,
    open_cents: incomeSchema.shape.cents,
    remaining_installments: z.number().int().nonnegative(),
  }),
);

export default async function CashLoans({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const shell = shellQuery(search);
  const page = readLoanPage(search.pagina);
  const query = (number: number) => {
    const params = new URLSearchParams(shell);
    if (number > 1) params.set('pagina', String(number));
    return params.size ? '?' + params.toString() : '';
  };
  const href = (number: number) => cashLoanRoute + query(number);
  const response = await client
    .from('cash_loans_read')
    .select(
      'id,description,creditor_name,next_due_date,last_due_date,open_cents,remaining_installments',
      { count: 'exact' },
    )
    .eq('household_id', membership.household_id)
    .order('description')
    .order('id')
    .range((page - 1) * loanPageSize, page * loanPageSize - 1);
  const parsed = loans.safeParse(response.data);
  const last = Math.max(1, Math.ceil((response.count ?? 0) / loanPageSize));
  if (!response.error && response.count !== null && page > last) redirect(href(last));
  return (
    <section className="stack">
      <PageHeader
        title="Compromissos com terceiros"
        actions={
          <>
            <Button
              asChild
              variant="outline"
              size="icon"
              aria-label="Voltar aos compromissos"
              title="Voltar aos compromissos"
            >
              <PrivateLink href={`/app/compromissos${query(1)}`}>
                <Icon name="arrow-left" />
              </PrivateLink>
            </Button>
            <Button asChild variant="outline">
              <PrivateLink href={thirdPartyCardRoute + query(1)}>Cartões de terceiros</PrivateLink>
            </Button>
            <Button asChild size="icon" aria-label="Novo empréstimo" title="Novo empréstimo">
              <PrivateLink href={`${cashLoanRoute}/novo${query(1)}`}>
                <Icon name="plus" />
              </PrivateLink>
            </Button>
          </>
        }
      />
      <ContentPanel flush>
        {response.error || response.count === null || !parsed.success ? (
          <CollectionState state="error" />
        ) : !parsed.data.length ? (
          <p className="collection-state" role="status">
            Nenhum empréstimo cadastrado.
          </p>
        ) : (
          <>
            <ol className="divide-y" aria-label="Empréstimos">
              {parsed.data.map((loan) => (
                <li key={loan.id} className="stack min-w-0 p-4">
                  <PrivateLink
                    className="action-link wrap-anywhere"
                    href={`${cashLoanRoute}/${loan.id}${query(page)}`}
                  >
                    {loan.description}
                  </PrivateLink>
                  <p className="wrap-anywhere text-sm text-muted-foreground">
                    {loan.creditor_name}
                  </p>
                  <dl className="summary-grid">
                    <div>
                      <dt>Saldo em aberto</dt>
                      <dd>
                        <MoneyValue cents={loan.open_cents} />
                      </dd>
                    </div>
                    <div>
                      <dt>Parcelas restantes</dt>
                      <dd>{loan.remaining_installments}</dd>
                    </div>
                    {loan.next_due_date && (
                      <div>
                        <dt>Próximo vencimento</dt>
                        <dd>{formatCivil(loan.next_due_date)}</dd>
                      </div>
                    )}
                    <div>
                      <dt>Último vencimento</dt>
                      <dd>{formatCivil(loan.last_due_date)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ol>
            <LoanPagination page={page} last={last} href={href} label="Páginas de empréstimos" />
          </>
        )}
      </ContentPanel>
    </section>
  );
}
