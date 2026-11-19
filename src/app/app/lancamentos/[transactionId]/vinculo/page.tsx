import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { reviewTransaction } from '@/server/transaction-review';
import {
  readCurrentTransfers,
  readTransferHistoryLegs,
  readTransferLink,
} from '@/server/transfers';
import { readTransactionIdentity } from '@/server/transaction-duplicates';
import { DuplicateIdentityNotice } from '../../duplicate-summary';
import { parseReviewFilters, reviewQuery } from '@/domain/transaction-review';
import { shellQuery } from '@/domain/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { ReviewHeadline, ReviewOriginal } from '../../review-summary';
import { TransferEditor } from '../../transfer-editor';
import { TransferSummary } from '../../transfer-summary';
import { CollectionState } from '@/components/collection-state';
import { reimbursementSourceSchema } from '@/app/app/acerto/reembolsos/reimbursement-contract';
import { parseResult } from '@/server/commands/result';

export default async function TransferPage({
  params,
  searchParams,
}: {
  params: Promise<{ transactionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { transactionId } = await params;
  if (!z.uuid().safeParse(transactionId).success) notFound();
  const search = await searchParams;
  const historical =
    typeof search.vinculo === 'string' && z.uuid().safeParse(search.vinculo).success
      ? search.vinculo
      : null;
  const [row, catalog, legs, current, history, identityDetail] = await Promise.all([
    client
      .from('review_transactions_history_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .eq('id', transactionId)
      .maybeSingle(),
    readManualCatalog(client, membership.household_id),
    readTransferHistoryLegs(client, membership.household_id, [transactionId]),
    readCurrentTransfers(client, membership.household_id, [transactionId]),
    historical
      ? readTransferLink(client, membership.household_id, historical)
      : Promise.resolve(null),
    readTransactionIdentity(client, membership.household_id, transactionId),
  ]);
  if (!row.error && !row.data) notFound();
  if (
    historical &&
    (!history || ![history.outgoing?.id, history.incoming?.id].includes(transactionId))
  )
    notFound();
  const original = reviewTransaction(row.data ?? {});
  const filters = parseReviewFilters(
    search,
    original.success ? original.data.period.slice(0, 7) : '2026-11',
  );
  const query = new URLSearchParams(shellQuery(search));
  if (filters.success)
    for (const [key, value] of new URLSearchParams(reviewQuery(filters.data)))
      query.set(key, value);
  if (typeof search.regra === 'string' && z.uuid().safeParse(search.regra).success)
    query.set('regra', search.regra);
  const record = history ?? current?.[0] ?? null;
  const readOnly =
    !identityDetail ||
    identityDetail.identity.transactionId !== identityDetail.identity.canonicalId;
  let canCompleteClosedReimbursement = false;
  if (
    !historical &&
    !readOnly &&
    record?.kind === 'COUPLE_SETTLEMENT' &&
    record.state === 'PENDING_COUNTERPART' &&
    record.outgoing?.id === transactionId &&
    record.outgoing.periodClosed
  ) {
    const response = await client.rpc('read_couple_reimbursement', { p_id: record.id });
    const reimbursement = parseResult(
      response.error ? null : response.data,
      reimbursementSourceSchema,
    );
    canCompleteClosedReimbursement =
      reimbursement.ok &&
      reimbursement.data.id === record.id &&
      reimbursement.data.status === 'CONFIRMED' &&
      reimbursement.data.proofStatus === 'PERIOD_CLOSED';
  }
  return (
    <section className="section-group stack">
      <PageHeader
        title="Vínculo entre movimentos"
        description="Escolha a finalidade e confira as duas origens. Identificar esta operação não confirma quitação nem baixa o saldo entre integrantes."
        actions={
          <Link
            className="action-link icon-action"
            href={`/app/lancamentos/${transactionId}?${query}`}
            aria-label="Voltar ao movimento"
            title="Voltar ao movimento"
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      {original.success && catalog ? (
        <ReviewHeadline row={original.data} catalog={catalog} />
      ) : (
        <CollectionState state="error" />
      )}
      {identityDetail && (
        <DuplicateIdentityNotice identity={identityDetail.identity} query={query.toString()} />
      )}
      {search.vinculo !== undefined && !historical ? (
        <p role="alert">
          O identificador do vínculo é inválido. Volte ao movimento para escolher uma operação.
        </p>
      ) : historical && record && catalog ? (
        <>
          <p>
            Consulta do histórico preservado. O estado abaixo corresponde à operação registrada.
          </p>
          <TransferSummary value={record} catalog={catalog} shell={query.toString()} />
        </>
      ) : readOnly ? (
        <>
          <p>
            {identityDetail
              ? 'Consulta da origem histórica. Novos vínculos e desfazimentos devem ser revistos na identidade ativa.'
              : 'Não foi possível conferir a identidade atual. O original permanece legível; novos vínculos e desfazimentos estão indisponíveis.'}
          </p>
          {record && catalog && (
            <TransferSummary value={record} catalog={catalog} shell={query.toString()} />
          )}
        </>
      ) : !filters.success || !catalog || !current || row.error || !original.success ? (
        <CollectionState state="error" />
      ) : !legs?.[0] ? (
        <p role="alert">
          Não foi possível conferir a elegibilidade desta origem. O original permanece preservado;
          confira importações desfeitas e pendências antes de tentar novamente.
        </p>
      ) : (
        <TransferEditor
          key={transactionId}
          source={legs[0]}
          record={record}
          catalog={catalog}
          query={query.toString()}
          canCompleteClosedReimbursement={canCompleteClosedReimbursement}
        />
      )}
      {original.success && catalog && (
        <details className="disclosure">
          <summary>Conferir dados originais do lançamento</summary>
          <ReviewOriginal row={original.data} catalog={catalog} />
        </details>
      )}
      <Link
        className="action-link icon-action"
        href={`/app/lancamentos?${query}`}
        aria-label="Voltar aos lançamentos filtrados"
        title="Voltar aos lançamentos filtrados"
      >
        <Icon name="arrow-left" />
      </Link>
    </section>
  );
}
