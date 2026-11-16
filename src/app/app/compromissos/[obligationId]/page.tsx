import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink as Link } from '@/components/private-link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { reviewApprovalSchema as approvalSchema } from '@/domain/transaction-review';
import { readManualCatalog } from '@/server/manual-catalog';
import { CollectionState } from '@/components/collection-state';
import { PurchaseSummary } from '@/components/purchase-summary';
import { shellQuery } from '@/domain/navigation';

export default async function PurchaseDetail({
  params,
  searchParams,
}: {
  params: Promise<{ obligationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { obligationId } = await params;
  if (!z.uuid().safeParse(obligationId).success) notFound();
  const [record, catalog] = await Promise.all([
    client
      .from('obligations_history_read')
      .select('snapshot,cancelled')
      .eq('household_id', membership.household_id)
      .eq('id', obligationId)
      .maybeSingle(),
    readManualCatalog(client, membership.household_id),
  ]);
  if (!record.error && !record.data) notFound();
  const approved = approvalSchema.safeParse(record.data?.snapshot);
  const search = await searchParams;
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina) ? search.pagina : '1';
  const shell = shellQuery({
    ...search,
    periodo: approved.success ? approved.data.period.slice(0, 7) : search.periodo,
  });
  const names = approved.success
    ? (approved.data.members.map(
        (id) =>
          catalog?.members.find((person) => person.id === id)?.name ?? 'Integrante não disponível',
      ) as [string, string])
    : null;
  return (
    <section className="section-group stack">
      <PageHeader
        title="Detalhe da compra"
        actions={
          <Link
            className="action-link icon-action"
            href={`/app/compromissos?${shell}&pagina=${page}`}
            aria-label="Voltar às compras"
            title="Voltar às compras"
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      {record.error ||
      !catalog ||
      !approved.success ||
      !names ||
      typeof record.data?.cancelled !== 'boolean' ? (
        <CollectionState state="error" />
      ) : (
        <>
          {record.data.cancelled && (
            <p role="status">
              Compra inativa: a classificação que a gerou foi desfeita. Não é contabilizada no
              consumo ativo; composição, rateio e histórico permanecem preservados.
            </p>
          )}
          <PurchaseSummary approval={approved.data} names={names} />
          <ul>
            {approved.data.components.map((component, index) => (
              <li key={index}>
                Categoria de {component.description}:{' '}
                {catalog.categories.find((category) => category.id === component.categoryId)
                  ?.name ?? 'Sem categoria / revisar'}
              </li>
            ))}
          </ul>
        </>
      )}
      <Link className="action-link" href={`/app/configuracoes?tipo=commitment.create&${shell}`}>
        Histórico de compras
      </Link>
      {approved.success && record.data?.cancelled === false && (
        <Link
          className="action-link icon-action"
          href={`/app/lancamentos/novo?${shell}&obrigacao=${obligationId}`}
          aria-label="Registrar movimento desta compra"
          title="Registrar movimento desta compra"
        >
          <Icon name="plus" />
        </Link>
      )}
    </section>
  );
}
