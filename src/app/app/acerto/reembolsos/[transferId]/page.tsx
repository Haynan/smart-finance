import { notFound } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { formatCivil } from '@/domain/dates/civil';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { readManualCatalog } from '@/server/manual-catalog';
import { readTransferLink } from '@/server/transfers';
import { settlementPageNumber } from '../../settlement-query';
import { reimbursementSourceSchema, reimbursementStatusLabels } from '../reimbursement-contract';
import { ReimbursementEditor } from '../reimbursement-editor';

export default async function CoupleReimbursementDetail({
  params,
  searchParams,
}: {
  params: Promise<{ transferId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { transferId } = await params;
  if (!z.uuid().safeParse(transferId).success) notFound();
  const search = await searchParams;
  const shell = shellQuery(search);
  const listQuery = new URLSearchParams(shell);
  const listPage = settlementPageNumber(search.pagina);
  if (listPage > 1) listQuery.set('pagina', String(listPage));
  const [response, catalog, transfer] = await Promise.all([
    client.rpc('read_couple_reimbursement', { p_id: transferId }),
    readManualCatalog(client, membership.household_id),
    readTransferLink(client, membership.household_id, transferId),
  ]);
  const result = parseResult(response.error ? null : response.data, reimbursementSourceSchema);
  if (!result.ok && (result.code === 'FORBIDDEN' || result.code === 'VALIDATION_ERROR')) notFound();
  const source = result.ok && result.data.id === transferId ? result.data : null;
  const payer = catalog?.members.find(({ id }) => id === source?.fromMemberId)?.name;
  const recipient = catalog?.members.find(({ id }) => id === source?.toMemberId)?.name;
  const movement = transfer?.outgoing?.id ?? transfer?.incoming?.id;
  const heading = (
    <PageHeader
      title="Reembolso do casal"
      actions={
        <PrivateLink
          className="action-link"
          href={`/app/acerto/reembolsos${listQuery.size ? `?${listQuery}` : ''}`}
        >
          Voltar aos reembolsos
        </PrivateLink>
      }
    />
  );

  return (
    <section className="stack">
      {heading}
      {!source || !payer || !recipient ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ContentPanel title={source.description}>
            <div className="stack">
              <p>{reimbursementStatusLabels[source.status]}</p>
              <p className="wrap-anywhere">
                {payer} → {recipient}
              </p>
              <dl className="purchase-totals">
                <div>
                  <dt>Valor da transferência</dt>
                  <dd>
                    <MoneyValue cents={source.amountCents} />
                  </dd>
                </div>
                {source.status !== 'PENDING' && (
                  <div>
                    <dt>
                      {source.status === 'REVERSED'
                        ? 'Valor revertido'
                        : 'Valor aplicado no acerto'}
                    </dt>
                    <dd>
                      <MoneyValue cents={source.appliedCents} />
                    </dd>
                  </div>
                )}
                {source.status === 'CONFIRMED' && (
                  <div>
                    <dt>Excedente pendente</dt>
                    <dd>
                      <MoneyValue cents={source.pendingCents} />
                    </dd>
                  </div>
                )}
                {source.paidOn && (
                  <div>
                    <dt>Data do movimento</dt>
                    <dd>{formatCivil(source.paidOn)}</dd>
                  </div>
                )}
                {source.postingDate && (
                  <div>
                    <dt>Data contábil</dt>
                    <dd>{formatCivil(source.postingDate)}</dd>
                  </div>
                )}
              </dl>
              {movement && (
                <PrivateLink
                  className="action-link"
                  href={`/app/lancamentos/${movement}/vinculo?${shell ? `${shell}&` : ''}vinculo=${source.id}`}
                >
                  Conferir vínculo entre movimentos
                </PrivateLink>
              )}
              {transfer ? (
                <ul className="stack" aria-label="Movimentos vinculados">
                  <li>
                    {transfer.outgoing ? (
                      <PrivateLink
                        className="action-link"
                        href={`/app/lancamentos/${transfer.outgoing.id}${shell ? `?${shell}` : ''}`}
                      >
                        Ver original da saída
                      </PrivateLink>
                    ) : (
                      <p>Saída ainda não vinculada.</p>
                    )}
                  </li>
                  <li>
                    {transfer.incoming ? (
                      <PrivateLink
                        className="action-link"
                        href={`/app/lancamentos/${transfer.incoming.id}${shell ? `?${shell}` : ''}`}
                      >
                        Ver original da entrada
                      </PrivateLink>
                    ) : (
                      <p>Contraparte pendente.</p>
                    )}
                  </li>
                </ul>
              ) : (
                <CollectionState state="error" />
              )}
            </div>
          </ContentPanel>
          <ReimbursementEditor source={source} names={[payer, recipient]} />
        </>
      )}
    </section>
  );
}
