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
import { LoanPagination, loanPageSize, readLoanPage } from '../loan-pagination';
import { thirdPartyCardRoute } from './card-summary';

const cards = z.array(
  z.object({
    id: z.uuid(),
    description: z.string().min(1),
    creditor_name: z.string().min(1),
    acquisition_last_due_date: civilDate,
    repayment_last_due_date: civilDate,
    open_cents: incomeSchema.shape.cents,
    remaining_installments: z.number().int().nonnegative(),
  }),
);

export default async function ThirdPartyCards({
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
  const href = (number: number) => thirdPartyCardRoute + query(number);
  const response = await client
    .from('third_party_cards_read')
    .select(
      'id,description,creditor_name,acquisition_last_due_date,repayment_last_due_date,open_cents,remaining_installments',
      { count: 'exact' },
    )
    .eq('household_id', membership.household_id)
    .order('description')
    .order('id')
    .range((page - 1) * loanPageSize, page * loanPageSize - 1);
  const parsed = cards.safeParse(response.data);
  const last = Math.max(1, Math.ceil((response.count ?? 0) / loanPageSize));
  if (!response.error && response.count !== null && page > last) redirect(href(last));
  return (
    <section className="stack">
      <PageHeader
        title="Cartões de terceiros"
        actions={
          <>
            <Button
              asChild
              size="icon"
              variant="outline"
              aria-label="Voltar aos compromissos com terceiros"
              title="Voltar aos compromissos com terceiros"
            >
              <PrivateLink href={`/app/compromissos/terceiros${query(1)}`}>
                <Icon name="arrow-left" />
              </PrivateLink>
            </Button>
            <Button
              asChild
              size="icon"
              aria-label="Nova compra no cartão de terceiro"
              title="Nova compra no cartão de terceiro"
            >
              <PrivateLink href={`${thirdPartyCardRoute}/nova${query(1)}`}>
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
            Nenhuma compra em cartão de terceiro cadastrada.
          </p>
        ) : (
          <>
            <ol className="divide-y" aria-label="Compras em cartões de terceiros">
              {parsed.data.map((card) => (
                <li key={card.id} className="stack min-w-0 p-4">
                  <PrivateLink
                    className="action-link wrap-anywhere"
                    href={`${thirdPartyCardRoute}/${card.id}${query(page)}`}
                  >
                    {card.description}
                  </PrivateLink>
                  <p className="wrap-anywhere text-sm text-muted-foreground">
                    {card.creditor_name}
                  </p>
                  <dl className="summary-grid">
                    <div>
                      <dt>Saldo a reembolsar</dt>
                      <dd>
                        <MoneyValue cents={card.open_cents} />
                      </dd>
                    </div>
                    <div>
                      <dt>Reembolsos restantes</dt>
                      <dd>{card.remaining_installments}</dd>
                    </div>
                    <div>
                      <dt>Último vencimento da compra</dt>
                      <dd>{formatCivil(card.acquisition_last_due_date)}</dd>
                    </div>
                    <div>
                      <dt>Último vencimento do reembolso</dt>
                      <dd>{formatCivil(card.repayment_last_due_date)}</dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ol>
            <LoanPagination
              page={page}
              last={last}
              href={href}
              label="Páginas de compras em cartões de terceiros"
            />
          </>
        )}
      </ContentPanel>
    </section>
  );
}
