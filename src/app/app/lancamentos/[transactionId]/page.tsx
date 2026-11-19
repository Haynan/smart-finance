import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { AssociatedOriginSummary } from '../origin-summary';
import { PrivateLink as Link } from '@/components/private-link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { manualTransaction } from '@/server/manual-transaction';
import { reviewTransaction } from '@/server/transaction-review';
import { ManualSummary } from '@/components/manual-summary';
import { PurchaseSummary } from '@/components/purchase-summary';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { shellQuery } from '@/domain/navigation';
import { parseReviewFilters, reviewQuery } from '@/domain/transaction-review';
import { reviewApprovalSchema as approvalSchema } from '@/domain/transaction-review';
import { incomePeriod } from '@/domain/money/income';
import { paymentPayloadSchema, paymentStatusSchema } from '@/domain/money/payments';
import { auditLabel } from '@/domain/audit';
import { PaymentEditor } from '../../acerto/payment-editor';
import { ReviewEditor } from '../review-editor';
import { ReviewOriginal, ReviewHeadline } from '../review-summary';
import { readRuleApplications, readClassificationRule } from '@/server/classification-rules';
import { RuleApplicationNotice } from '../../configuracoes/regras/rule-summary';
import { RuleApplyForm } from '../../configuracoes/regras/rule-controls';
import { readCurrentTransfers, readTransferLinks } from '@/server/transfers';
import { TransferNotice } from '../transfer-summary';
import {
  readTransactionIdentity,
  readIdentityOrigins,
  readDuplicateCandidates,
  readDuplicateMerges,
} from '@/server/transaction-duplicates';
import { DuplicateIdentityNotice, duplicateStateLabels } from '../duplicate-summary';

function pageNumber(value: unknown) {
  return typeof value === 'string' && /^[1-9]\d{0,4}$/.test(value) ? Number(value) : 1;
}
export default async function TransactionDetail({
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
  const linkPage = pageNumber(search.vinculosPagina),
    historyPage = pageNumber(search.historicoPagina),
    purchasePage = pageNumber(search.comprasPagina),
    operationPage = pageNumber(search.operacoesPagina),
    originPage = pageNumber(search.origensPagina);
  const [
    row,
    links,
    catalog,
    directPayment,
    history,
    applications,
    transfers,
    transferHistory,
    identityDetail,
    duplicateCandidates,
    duplicateMerges,
  ] = await Promise.all([
    client
      .from('review_transactions_history_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .eq('id', transactionId)
      .maybeSingle(),
    client
      .from('transaction_obligation_links_history_read')
      .select('obligation_id,cents', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .eq('transaction_id', transactionId)
      .order('obligation_id')
      .range((linkPage - 1) * 50, linkPage * 50 - 1),
    readManualCatalog(client, membership.household_id),
    client
      .from('payments_read')
      .select('id,status,version,posting_date')
      .eq('household_id', membership.household_id)
      .eq('transaction_id', transactionId)
      .maybeSingle(),
    client
      .from('audit_events')
      .select('id,action,reason,created_at', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .eq('entity_id', transactionId)
      .order('created_at', { ascending: false })
      .order('id')
      .range((historyPage - 1) * 5, historyPage * 5 - 1),
    readRuleApplications(client, membership.household_id, [transactionId]),
    readCurrentTransfers(client, membership.household_id, [transactionId]),
    readTransferLinks(client, membership.household_id, { transactionId, page: operationPage }),
    readTransactionIdentity(client, membership.household_id, transactionId),
    readDuplicateCandidates(client, membership.household_id, { transactionId, page: 1 }),
    readDuplicateMerges(client, membership.household_id, { transactionId, page: 1 }),
  ]);
  const receivedCardPayment = transfers?.find(
    (entry) => entry.kind === 'CARD_PAYMENT' && entry.incoming?.id === transactionId,
  );
  const payment =
    !directPayment.error && !directPayment.data && receivedCardPayment
      ? await client
          .from('payments_read')
          .select('id,status,version,posting_date')
          .eq('household_id', membership.household_id)
          .eq('transfer_link_id', receivedCardPayment.id)
          .maybeSingle()
      : directPayment;
  if (!row.error && !row.data) notFound();
  const record = row.data ? reviewTransaction(row.data) : null;
  const readOnly =
    !identityDetail ||
    identityDetail.identity.transactionId !== identityDetail.identity.canonicalId;
  const origins =
    identityDetail && !readOnly
      ? await readIdentityOrigins(client, membership.household_id, {
          canonicalId: transactionId,
          page: originPage,
        })
      : null;
  const parsed = parseReviewFilters(
    search,
    record?.success ? record.data.period.slice(0, 7) : '2026-11',
  );
  const shell = shellQuery(search);
  const query = new URLSearchParams(shell);
  if (typeof search.regra === 'string' && z.uuid().safeParse(search.regra).success)
    query.set('regra', search.regra);
  if (parsed.success)
    for (const [key, value] of new URLSearchParams(reviewQuery(parsed.data))) query.set(key, value);
  const detailHref = (extra: Record<string, string>) => {
    const params = new URLSearchParams(query);
    for (const key of [
      'vinculosPagina',
      'historicoPagina',
      'comprasPagina',
      'comprasPeriodo',
      'operacoesPagina',
      'origensPagina',
    ])
      if (typeof search[key] === 'string') params.set(key, search[key]);
    for (const [key, value] of Object.entries(extra)) params.set(key, value);
    return `/app/lancamentos/${transactionId}?${params}`;
  };
  const ids =
    links.data?.map((link) => link.obligation_id).filter((id): id is string => id !== null) ?? [];
  const linked = ids.length
    ? await client
        .from('obligations_history_read')
        .select('id,snapshot')
        .eq('household_id', membership.household_id)
        .in('id', ids)
    : { data: [], error: null };
  const approvals = linked.data?.map((obligation) => ({
    id: obligation.id,
    approval: approvalSchema.safeParse(obligation.snapshot),
  }));
  const purchasesPeriod = incomePeriod.safeParse(
    `${typeof search.comprasPeriodo === 'string' ? search.comprasPeriodo : record?.success ? record.data.period.slice(0, 7) : '2026-11'}-01`,
  );
  const options =
    !readOnly && record?.success && !record.data.hasObligation && purchasesPeriod.success
      ? await client
          .from('obligations_read')
          .select('id,version,description,total', { count: 'exact' })
          .eq('household_id', membership.household_id)
          .eq('period', purchasesPeriod.data)
          .not('commitment_kind', 'in', '(CASH_LOAN,THIRD_PARTY_ACQUISITION,THIRD_PARTY_CARD)')
          .or(
            `card_purchase_account_id.is.null,card_purchase_account_id.eq.${record.data.accountId}`,
          )
          .order('due_date')
          .order('id')
          .range((purchasePage - 1) * 50, purchasePage * 50 - 1)
      : null;
  const optionSchema = z.object({
    id: z.uuid(),
    version: z.number().int().positive(),
    description: z.string(),
    total: z.string(),
  });
  const optionsParsed = z.array(optionSchema).safeParse(options?.data ?? []);
  const status = payment.data ? paymentStatusSchema.safeParse(payment.data.status) : null;
  const contributions = payment.data
    ? await client
        .from('payment_contributions_read')
        .select('member_id,cents')
        .eq('household_id', membership.household_id)
        .eq('payment_id', payment.data.id)
        .eq(
          'payment_version',
          payment.data.status === 'REVERSED' ? payment.data.version - 1 : payment.data.version,
        )
    : null;
  const account = catalog?.accounts.find((account) => account.id === row.data?.account_id);
  const initial = paymentPayloadSchema.shape.contributions.safeParse(
    payment.data
      ? catalog?.members.map(
          (member) =>
            contributions?.data?.find((contribution) => contribution.member_id === member.id)
              ?.cents,
        )
      : catalog?.members.map((member) =>
          member.id === record?.data?.payerId ? record.data.cents : '0',
        ),
  );
  const manual = row.data?.source === 'MANUAL' ? manualTransaction(row.data, ids[0] ?? null) : null;
  const application = applications?.[0];
  const ruleId =
    typeof search.regra === 'string' && z.uuid().safeParse(search.regra).success
      ? search.regra
      : application?.state === 'SUGGESTED' && application.reasonCode !== 'TIE'
        ? application.ruleId
        : null;
  const rule = ruleId
    ? await readClassificationRule(client, membership.household_id, ruleId)
    : null;
  const failed =
    !catalog ||
    row.error ||
    links.error ||
    links.count === null ||
    !record?.success ||
    !approvals ||
    linked.error ||
    approvals.length !== ids.length ||
    approvals.some((item) => !item.approval.success) ||
    !parsed.success;
  return (
    <section className="section-group stack">
      <PageHeader
        title="Detalhe do movimento"
        actions={
          <Link
            className="action-link icon-action"
            href={`/app/lancamentos?${query}`}
            aria-label="Voltar aos lançamentos"
            title="Voltar aos lançamentos"
          >
            <Icon name="arrow-left" />
          </Link>
        }
      />
      {failed || !record?.success || !catalog ? (
        <CollectionState state="error" />
      ) : (
        <>
          {identityDetail && (
            <DuplicateIdentityNotice identity={identityDetail.identity} query={query.toString()} />
          )}
          {!identityDetail && (
            <p role="alert">
              Não foi possível conferir a identidade atual. O original permanece legível; edição e
              novos comandos estão indisponíveis.
            </p>
          )}
          <ReviewHeadline row={record.data} catalog={catalog} />
          {payment.data && status?.success && (
            <p className="status">
              Pagamento:{' '}
              {status.data === 'CONFIRMED'
                ? 'Confirmado'
                : status.data === 'REVERSED'
                  ? 'Revertido'
                  : 'Provisório'}
            </p>
          )}
          {!readOnly && !record.data.importUndoneAt && (
            <div className="page-actions">
              {record.data.cents !== null && (
                <a className="action-link" href="#movement-review">
                  Revisar classificação
                </a>
              )}
              <Link
                className="action-link icon-action"
                href={`/app/lancamentos/${transactionId}/vinculo?${query}`}
                aria-label="Conferir operação e contraparte"
                title="Conferir operação e contraparte"
              >
                <Icon name="eye" />
              </Link>
            </div>
          )}
          {applications === null ? (
            <p role="alert">Não foi possível consultar a revisão de regras deste lançamento.</p>
          ) : (
            application && (
              <RuleApplicationNotice
                application={application}
                catalog={catalog}
                shell={shell}
                detailed
                readOnly={readOnly}
              />
            )
          )}
          {!readOnly && !record.data.importUndoneAt && (
            <Link
              className="action-link icon-action"
              href={`/app/configuracoes/regras/nova?${shell}&lancamento=${transactionId}`}
              aria-label="Criar regra deste lançamento"
              title="Criar regra deste lançamento"
            >
              <Icon name="plus" />
            </Link>
          )}
          {!readOnly && rule && (
            <RuleApplyForm
              key={`${transactionId}:${rule.id}`}
              rule={rule}
              rows={[record.data]}
              catalog={catalog}
            />
          )}
          <h3>Vínculo entre movimentos</h3>
          {transfers === null ? (
            <CollectionState state="error" />
          ) : transfers.length ? (
            transfers.map((transfer) => (
              <div key={transfer.id} className="stack">
                <TransferNotice
                  value={transfer}
                  href={`/app/lancamentos/${transactionId}/vinculo?${query}`}
                />
                {transfer.kind === 'COUPLE_SETTLEMENT' && (
                  <Link
                    className="action-link"
                    href={`/app/acerto/reembolsos/${transfer.id}${shell ? `?${shell}` : ''}`}
                  >
                    Ver reembolso do casal
                  </Link>
                )}
              </div>
            ))
          ) : (
            <p>
              Sem vínculo bilateral identificado. Nome e descrição não definem a finalidade da
              operação.
            </p>
          )}
          {!readOnly && !record.data.importUndoneAt && (
            <Link
              className="action-link"
              href={`/app/lancamentos/${transactionId}/vinculo?${query}`}
            >
              {transfers?.length
                ? 'Conferir operação identificada'
                : 'Identificar operação e contraparte'}
            </Link>
          )}
          {transferHistory === null ? (
            <CollectionState state="error" />
          ) : (
            transferHistory.count > 0 && (
              <details className="disclosure">
                <summary>Histórico de vínculos entre movimentos</summary>
                <ul className="purchase-list">
                  {transferHistory.rows.map((transfer) => (
                    <li key={transfer.id}>
                      <TransferNotice
                        value={transfer}
                        href={`/app/lancamentos/${transactionId}/vinculo?${query}&vinculo=${transfer.id}`}
                      />
                      <Link
                        className="action-link"
                        href={`/app/configuracoes?tipo=transfer.save&${shell}`}
                      >
                        Histórico de identificação de operações
                      </Link>
                    </li>
                  ))}
                </ul>
                <nav aria-label="Histórico de operações">
                  <p>
                    Página {operationPage} de {transferHistory.lastPage} · {transferHistory.count}{' '}
                    operações
                  </p>
                  {operationPage > 1 && (
                    <Link
                      className="action-link"
                      href={detailHref({ operacoesPagina: String(operationPage - 1) })}
                    >
                      Operações anteriores
                    </Link>
                  )}
                  {operationPage < transferHistory.lastPage && (
                    <Link
                      className="action-link"
                      href={detailHref({ operacoesPagina: String(operationPage + 1) })}
                    >
                      Próximas operações
                    </Link>
                  )}
                </nav>
              </details>
            )
          )}
          <div className="detail-layout">
            <section className="surface stack">
              <h3>Componentes, rateios e vínculos</h3>
              {!readOnly &&
                record.data.accountType === 'CREDIT_CARD' &&
                record.data.direction === 'OUT' &&
                record.data.reviewState === 'CONFIRMED' &&
                !record.data.importUndoneAt &&
                (record.data.economicType === 'EXPENSE' || record.data.economicType === 'FEE') &&
                record.data.cents &&
                record.data.cents !== '0' &&
                record.data.obligationId && (
                  <Link
                    className="action-link"
                    href={`/app/contas/parcelamentos/nova?${shell}&origem=${transactionId}`}
                  >
                    Organizar parcelamento
                  </Link>
                )}
              {!links.count && (
                <p>
                  Sem compra vinculada. Classifique com uma composição nova ou escolha uma compra
                  existente, para registrar o consumo uma única vez.
                </p>
              )}
              {approvals?.map(
                (item) =>
                  item.approval.success && (
                    <section className="section-group stack" key={item.id}>
                      <h4>Responsabilidade financeira da compra vinculada</h4>
                      <PurchaseSummary
                        approval={item.approval.data}
                        names={[catalog.members[0].name, catalog.members[1].name]}
                      />
                      <ul>
                        {item.approval.data.components.map((component, index) => (
                          <li key={index}>
                            Categoria de {component.description}:{' '}
                            {catalog.categories.find(
                              (category) => category.id === component.categoryId,
                            )?.name ?? 'Sem categoria / revisar'}
                          </li>
                        ))}
                      </ul>
                      <p>
                        Valor deste movimento vinculado:{' '}
                        <MoneyValue
                          cents={
                            links.data?.find((link) => link.obligation_id === item.id)?.cents ??
                            null
                          }
                        />
                      </p>
                      <Link
                        className="action-link icon-action"
                        href={`/app/compromissos/${item.id}?${shell}`}
                        aria-label="Ver compra vinculada"
                        title="Ver compra vinculada"
                      >
                        <Icon name="eye" />
                      </Link>
                    </section>
                  ),
              )}
              {(links.count ?? 0) > 50 && (
                <nav aria-label="Paginação dos vínculos">
                  <p>
                    Página {linkPage} · {links.count} vínculos
                  </p>
                  {linkPage > 1 && (
                    <Link
                      className="action-link"
                      href={detailHref({ vinculosPagina: String(linkPage - 1) })}
                    >
                      Vínculos anteriores
                    </Link>
                  )}
                  {linkPage * 50 < (links.count ?? 0) && (
                    <Link
                      className="action-link"
                      href={detailHref({ vinculosPagina: String(linkPage + 1) })}
                    >
                      Próximos vínculos
                    </Link>
                  )}
                </nav>
              )}
            </section>
            {!readOnly && record.data.cents !== null && !record.data.importUndoneAt && (
              <aside
                className="form-panel stack"
                id="movement-review"
                aria-label="Revisão do movimento"
                tabIndex={-1}
              >
                {!record.data.hasObligation && (
                  <>
                    <form
                      method="get"
                      className="history-filters"
                      aria-label="Buscar compra existente"
                    >
                      {[...query]
                        .filter(([key]) => !['comprasPagina', 'comprasPeriodo'].includes(key))
                        .map(([key, value]) => (
                          <input key={key} type="hidden" name={key} value={value} />
                        ))}
                      <label>
                        Competência das compras existentes
                        <input
                          name="comprasPeriodo"
                          type="month"
                          defaultValue={
                            purchasesPeriod.success
                              ? purchasesPeriod.data.slice(0, 7)
                              : record.data.period.slice(0, 7)
                          }
                        />
                      </label>
                      <Button type="submit">Buscar compras existentes</Button>
                    </form>
                    {options?.error || !purchasesPeriod.success || !optionsParsed.success ? (
                      <CollectionState state="error" />
                    ) : (
                      <>
                        <p>
                          Compras da competência selecionada · página {purchasePage} ·{' '}
                          {options?.count ?? 0} registros. Escolher um vínculo preserva a composição
                          aprovada.
                        </p>
                        {purchasePage > 1 && (
                          <Link
                            className="action-link"
                            href={detailHref({ comprasPagina: String(purchasePage - 1) })}
                          >
                            Compras anteriores
                          </Link>
                        )}
                        {purchasePage * 50 < (options?.count ?? 0) && (
                          <Link
                            className="action-link"
                            href={detailHref({ comprasPagina: String(purchasePage + 1) })}
                          >
                            Próximas compras
                          </Link>
                        )}
                      </>
                    )}
                  </>
                )}
                <ReviewEditor
                  key={transactionId}
                  rows={[record.data]}
                  catalog={catalog}
                  obligations={
                    optionsParsed.success
                      ? optionsParsed.data.map((option) => ({
                          id: option.id,
                          version: option.version,
                          description: option.description,
                          cents: option.total,
                        }))
                      : []
                  }
                />
              </aside>
            )}
          </div>
          <h3>Pagamento</h3>
          {payment.error ||
          (payment.data && (!status?.success || contributions?.error || !initial.success)) ? (
            <CollectionState state="error" />
          ) : (
            <>
              {payment.data && status?.success && (
                <section className="section-group stack">
                  <h4>
                    {status.data === 'REVERSED'
                      ? 'Pagamento revertido'
                      : status.data === 'CONFIRMED'
                        ? 'Pagamento confirmado'
                        : 'Pagamento provisório'}
                  </h4>
                  <Link
                    className="action-link icon-action"
                    href={`/app/acerto/pagamentos/${payment.data.id}?${shell}`}
                    aria-label="Ver pagamento"
                    title="Ver pagamento"
                  >
                    <Icon name="eye" />
                  </Link>
                </section>
              )}
              {!readOnly &&
                record.data.source === 'MANUAL' &&
                account &&
                account.type !== 'CREDIT_CARD' &&
                record.data.direction === 'OUT' &&
                ['EXPENSE', 'FEE'].includes(record.data.economicType) &&
                record.data.hasObligation &&
                record.data.cents !== null &&
                initial.success &&
                status?.data !== 'CONFIRMED' && (
                  <PaymentEditor
                    key={`${transactionId}:${payment.data?.version ?? 0}`}
                    transactionId={transactionId}
                    amount={record.data.cents}
                    date={payment.data?.posting_date ?? record.data.date}
                    accountType={account.type}
                    initial={initial.data}
                    names={[catalog.members[0].name, catalog.members[1].name]}
                    shell={shell}
                  />
                )}
              {!payment.data && (
                <p>
                  Nenhum pagamento registrado. Classificação e estado bancário não comprovam
                  quitação.
                </p>
              )}
            </>
          )}
          <h3>Revisão de identidade e possíveis duplicados</h3>
          {duplicateCandidates === null ? (
            <CollectionState state="error" />
          ) : !duplicateCandidates.count ? (
            <p>Sem coincidências registradas para esta origem.</p>
          ) : (
            <>
              <ul>
                {duplicateCandidates.rows.map((candidate) => (
                  <li key={candidate.id}>
                    <Link
                      className="action-link"
                      href={`/app/lancamentos/duplicados/${candidate.id}?${query}`}
                    >
                      {duplicateStateLabels[candidate.effectiveState]}:{' '}
                      {candidate.first.transaction.description} /{' '}
                      {candidate.second.transaction.description}
                    </Link>
                  </li>
                ))}
              </ul>
              <Link
                className="action-link icon-action"
                href={`/app/lancamentos/duplicados?${query}&lancamento=${transactionId}`}
                aria-label="Ver todas as coincidências desta origem"
                title="Ver todas as coincidências desta origem"
              >
                <Icon name="eye" />
              </Link>
            </>
          )}
          {duplicateMerges?.count ? (
            <details className="disclosure">
              <summary>Histórico de mesclagens desta origem</summary>
              <ul>
                {duplicateMerges.rows.map((merge) => (
                  <li key={merge.id}>
                    <Link
                      className="action-link"
                      href={`/app/lancamentos/duplicados/${merge.candidateId}?${query}&mesclagem=${merge.id}`}
                    >
                      {merge.state === 'ACTIVE' ? 'Associação ativa' : 'Mesclagem desfeita'} ·{' '}
                      {merge.reason}
                    </Link>
                  </li>
                ))}
              </ul>
            </details>
          ) : duplicateMerges === null ? (
            <CollectionState state="error" />
          ) : null}
          {!readOnly && origins === null ? (
            <CollectionState state="error" />
          ) : origins && origins.count > 1 ? (
            <details className="disclosure">
              <summary>Origens associadas a esta identidade ({origins.count})</summary>
              <ul className="purchase-list">
                {origins.rows.map((origin) => (
                  <AssociatedOriginSummary
                    key={origin.transaction.id}
                    origin={origin}
                    query={query.toString()}
                  />
                ))}
              </ul>
              <nav aria-label="Origens associadas">
                <p>
                  Página {originPage} de {origins.lastPage}
                </p>
                {originPage > 1 && (
                  <Link
                    className="action-link"
                    href={detailHref({ origensPagina: String(originPage - 1) })}
                  >
                    Origens anteriores
                  </Link>
                )}
                {originPage < origins.lastPage && (
                  <Link
                    className="action-link"
                    href={detailHref({ origensPagina: String(originPage + 1) })}
                  >
                    Próximas origens
                  </Link>
                )}
              </nav>
            </details>
          ) : null}
          <details className="disclosure">
            <summary>Conferir dados originais do lançamento</summary>
            {manual?.success ? (
              <ManualSummary entry={manual.data} catalog={catalog} status={manual.data.status} />
            ) : (
              <ReviewOriginal row={record.data} catalog={catalog} />
            )}
            {manual?.success && (
              <ReviewOriginal
                row={record.data}
                catalog={catalog}
                heading="Dados originais do lançamento"
              />
            )}
          </details>
          <details className="disclosure">
            <summary>Histórico deste lançamento</summary>

            {history.error || history.count === null ? (
              <CollectionState state="error" />
            ) : !history.data.length ? (
              <p>
                Sem alterações de classificação registradas. A origem acima permanece preservada.
              </p>
            ) : (
              <>
                <ul className="purchase-list">
                  {history.data.map((event) => (
                    <li key={event.id}>
                      <p>
                        {auditLabel(event.action)} ·{' '}
                        {new Intl.DateTimeFormat('pt-BR', {
                          dateStyle: 'short',
                          timeStyle: 'short',
                          timeZone: 'America/Fortaleza',
                        }).format(new Date(event.created_at))}
                      </p>
                      <p>Motivo: {event.reason}</p>
                      <Link
                        className="action-link icon-action"
                        href={`/app/configuracoes/historico/${event.id}?${shell}`}
                        aria-label="Ver alteração completa"
                        title="Ver alteração completa"
                      >
                        <Icon name="eye" />
                      </Link>
                    </li>
                  ))}
                </ul>
                <nav aria-label="Paginação do histórico">
                  <p>
                    Página {historyPage} · {history.count} alterações
                  </p>
                  {historyPage > 1 && (
                    <Link
                      className="action-link"
                      href={detailHref({ historicoPagina: String(historyPage - 1) })}
                    >
                      Alterações anteriores
                    </Link>
                  )}
                  {historyPage * 5 < history.count && (
                    <Link
                      className="action-link"
                      href={detailHref({ historicoPagina: String(historyPage + 1) })}
                    >
                      Próximas alterações
                    </Link>
                  )}
                </nav>
              </>
            )}
          </details>
        </>
      )}
      <Link className="action-link" href={`/app/configuracoes?tipo=transaction.manual&${shell}`}>
        Histórico de lançamentos
      </Link>
      <Link className="action-link" href={`/app/configuracoes?tipo=transaction.classify&${shell}`}>
        Histórico de classificações
      </Link>
    </section>
  );
}
