import { redirect } from 'next/navigation';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil } from '@/domain/dates/civil';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { settlementPageNumber } from '../settlement-query';
import {
  proofLabels,
  reimbursementListSchema,
  reimbursementStatusLabels,
} from './reimbursement-contract';

export default async function CoupleReimbursements({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client } = await privatePage();
  const search = await searchParams;
  const shell = shellQuery(search);
  const page = settlementPageNumber(search.pagina);
  const href = (targetPage: number, target?: string) => {
    const query = new URLSearchParams(shell);
    if (targetPage > 1) query.set('pagina', String(targetPage));
    return `/app/acerto/reembolsos${target ? `/${target}` : ''}${query.size ? `?${query}` : ''}`;
  };
  const response = await client.rpc('list_couple_reimbursement_links', { p_page: page });
  const result = parseResult(response.error ? null : response.data, reimbursementListSchema);
  const list = result.ok && result.data.page === page ? result.data : null;
  const last = list ? Math.max(1, Math.ceil(list.total / list.pageSize)) : page;
  if (list && page > last) redirect(href(last));

  return (
    <section className="stack">
      <PageHeader
        title="Reembolsos do casal"
        actions={
          <PrivateLink className="action-link" href={`/app/acerto${shell ? `?${shell}` : ''}`}>
            Voltar ao acerto
          </PrivateLink>
        }
      />
      <ContentPanel
        title="Reembolsos a conciliar"
        description="Vínculos pendentes e excedentes de todas as competências."
      >
        {!list ? (
          <CollectionState state="error" />
        ) : !list.rows.length ? (
          <p>
            Nenhum reembolso pendente. Identifique um acerto entre integrantes em Lançamentos para
            revisá-lo aqui.
          </p>
        ) : (
          <ul className="stack">
            {list.rows.map((row) => (
              <li key={row.id} className="surface stack min-w-0">
                <h3 className="wrap-anywhere">{row.description}</h3>
                <p>
                  {reimbursementStatusLabels[row.status]}
                  {row.paidOn && ` · ${formatCivil(row.paidOn)}`}
                </p>
                {row.proofStatus !== 'PROVEN' && <p>{proofLabels[row.proofStatus]}.</p>}
                <p>
                  Valor da transferência <MoneyValue cents={row.amountCents} />
                </p>
                {row.pendingCents !== '0' && (
                  <p>
                    Excedente pendente <MoneyValue cents={row.pendingCents} />
                  </p>
                )}
                <PrivateLink className="action-link" href={href(page, row.id)}>
                  Ver reembolso
                </PrivateLink>
              </li>
            ))}
          </ul>
        )}
        {list && last > 1 && (
          <nav className="pagination" aria-label="Paginação · Reembolsos a conciliar">
            {page > 1 && (
              <Button asChild variant="outline" size="icon" aria-label="Página anterior">
                <PrivateLink href={href(page - 1)}>
                  <Icon name="arrow-left" />
                </PrivateLink>
              </Button>
            )}
            <span>
              Página {page} de {last}
            </span>
            {page < last && (
              <Button asChild variant="outline" size="icon" aria-label="Próxima página">
                <PrivateLink href={href(page + 1)}>
                  <Icon name="arrow-right" />
                </PrivateLink>
              </Button>
            )}
          </nav>
        )}
      </ContentPanel>
      <PrivateLink className="action-link" href={`/app/lancamentos${shell ? `?${shell}` : ''}`}>
        Consultar lançamentos
      </PrivateLink>
    </section>
  );
}
