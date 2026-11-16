import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { FormPanel } from '@/components/form-panel';
import { z } from 'zod';
import { notFound, redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { env } from '@/lib/env/server';
import { connectionRecordSchema, connectionModeLabels } from '@/domain/connections';
import {
  duplicateCandidateSchema,
  importedBillSchema,
  importedTransactionSchema,
  importSourceLabels,
} from '@/domain/imports';
import { formatCivil } from '@/domain/dates/civil';
import { sourceDate } from '@/domain/dates/calendar';
import { shellQuery } from '@/domain/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { MoneyValue } from '@/components/financial-fields';
import { CollectionState } from '@/components/collection-state';
import { ImportForm } from '../import-form';
import { SyncControls } from '../sync-controls';
import { syncJobReadSchema } from '@/domain/sync';
import { ConnectionStatus } from '../connection-status';
import { ConnectionStateForm } from '../connection-state-form';

function pageNumber(raw: unknown) {
  return typeof raw === 'string' && /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 1;
}
function Pagination({
  label,
  page,
  last,
  count,
  href,
}: {
  label: string;
  page: number;
  last: number;
  count: number;
  href: (page: number) => string;
}) {
  return (
    <nav aria-label={label}>
      <p>
        Página {page} de {last} · {count} registros
      </p>
      <div className="flex flex-wrap gap-4">
        {page > 1 && (
          <Link className="action-link" href={href(page - 1)}>
            Página anterior
          </Link>
        )}
        {page < last && (
          <Link className="action-link" href={href(page + 1)}>
            Próxima página
          </Link>
        )}
      </div>
    </nav>
  );
}

export default async function ImportedHistory({
  params,
  searchParams,
}: {
  params: Promise<{ connectionId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { connectionId } = await params;
  if (!z.uuid().safeParse(connectionId).success) notFound();
  const search = await searchParams;
  const shell = shellQuery(search);
  const page = pageNumber(search.pagina),
    billsPage = pageNumber(search.paginaFaturas),
    candidatesPage = pageNumber(search.paginaCoincidencias);
  const href = (transactions: number, bills: number, candidates = candidatesPage) =>
    `/app/configuracoes/conexoes/${connectionId}?${shellQuery(search)}&pagina=${transactions}&paginaFaturas=${bills}&paginaCoincidencias=${candidates}`;
  const [connection, refs, transactions, bills, catalog, jobs] = await Promise.all([
    client
      .from('bank_connections_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .eq('id', connectionId)
      .maybeSingle(),
    client
      .from('external_account_refs_read')
      .select('*', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .eq('connection_id', connectionId)
      .order('created_at'),
    client
      .from('imported_transactions_read')
      .select('*', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .eq('connection_id', connectionId)
      .order('civil_date', { ascending: false })
      .order('transaction_id')
      .range((page - 1) * 20, page * 20 - 1),
    client
      .from('imported_bills_read')
      .select('*', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .eq('connection_id', connectionId)
      .order('external_id')
      .order('id')
      .range((billsPage - 1) * 20, billsPage * 20 - 1),
    readManualCatalog(client, membership.household_id),
    client
      .from('sync_jobs_read')
      .select('id,state,version,next_attempt_at,last_error_code,consecutive_failures')
      .eq('household_id', membership.household_id)
      .eq('connection_id', connectionId)
      .order('updated_at', { ascending: false })
      .limit(1),
  ]);
  if (!connection.error && !connection.data) notFound();
  const owner = connectionRecordSchema.safeParse(connection.data);
  const entries = z.array(importedTransactionSchema).safeParse(transactions.data);
  const invoices = z.array(importedBillSchema).safeParse(bills.data);
  const aliases = z
    .array(z.object({ id: z.uuid(), account_id: z.uuid(), valid_until: z.string().nullable() }))
    .safeParse(refs.data);
  if (
    connection.error ||
    !owner.success ||
    refs.error ||
    !aliases.success ||
    refs.count !== aliases.data.length ||
    transactions.error ||
    transactions.count === null ||
    !entries.success ||
    bills.error ||
    bills.count === null ||
    !invoices.success ||
    !catalog ||
    aliases.data.some((ref) => !catalog.accounts.some((account) => account.id === ref.account_id))
  )
    return (
      <section className="section-group stack">
        <PageHeader title="Histórico da conexão" />
        <CollectionState state="error" />
        <Link className="action-link" href={href(page, billsPage)}>
          Tentar novamente
        </Link>
      </section>
    );
  const accountIds = [...new Set(aliases.data.map((ref) => ref.account_id))];
  const candidates = accountIds.length
    ? await client
        .from('duplicate_candidates_read')
        .select('*', { count: 'exact' })
        .eq('household_id', membership.household_id)
        .in('account_id', accountIds)
        .order('created_at', { ascending: false })
        .order('id')
        .range((candidatesPage - 1) * 20, candidatesPage * 20 - 1)
    : { data: [], error: null, count: 0 };
  const coincidences = z.array(duplicateCandidateSchema).safeParse(candidates.data);
  if (candidates.error || candidates.count === null || !coincidences.success)
    return (
      <section className="section-group stack">
        <PageHeader title="Histórico da conexão" />
        <CollectionState state="error" />
        <Link className="action-link" href={href(page, billsPage)}>
          Tentar novamente
        </Link>
      </section>
    );
  const last = Math.max(1, Math.ceil(transactions.count / 20)),
    lastBills = Math.max(1, Math.ceil(bills.count / 20)),
    lastCandidates = Math.max(1, Math.ceil(candidates.count / 20));
  if (page > last || billsPage > lastBills || candidatesPage > lastCandidates)
    redirect(
      href(
        Math.min(page, last),
        Math.min(billsPage, lastBills),
        Math.min(candidatesPage, lastCandidates),
      ),
    );
  const now = new Date();
  const today = sourceDate(now.toISOString(), 'instant').civil;
  const from = sourceDate(new Date(now.getTime() - 365 * 86400000).toISOString(), 'instant').civil;
  const configured =
    env.PLUGGY_MODE === 'mock' ||
    !!(
      env[`PLUGGY_${owner.data.slot}_CLIENT_ID`] && env[`PLUGGY_${owner.data.slot}_CLIENT_SECRET`]
    );
  const accountName = (id: string) =>
    catalog.accounts.find((account) => account.id === id)?.name ?? 'Conta indisponível';
  const syncJobs = z.array(syncJobReadSchema).safeParse(jobs.data);
  const canRead =
    owner.data.status === 'ACTIVE' &&
    owner.data.failure_kind !== 'BLOCKED' &&
    (!owner.data.consent_expires_at || Date.parse(owner.data.consent_expires_at) > now.getTime()) &&
    !['LOGIN_ERROR', 'WAITING_USER_INPUT'].includes(owner.data.provider_status);
  return (
    <section className="section-group stack">
      <PageHeader title="Histórico da conexão" />
      <p>
        {owner.data.connector_name ?? 'Integração sem nome informado'} ·{' '}
        {connectionModeLabels[owner.data.mode]} · espaço {owner.data.slot}.
      </p>
      <p>
        Histórico guardado no aplicativo. Dados ausentes ou fora da janela consultada não apagam
        registros anteriores. Importação não classifica compras nem concilia pagamentos.
      </p>
      <ConnectionStatus connection={owner.data} now={now.getTime()} />
      {owner.data.mode === env.PLUGGY_MODE && owner.data.status !== 'ARCHIVED' && (
        <FormPanel title="Sincronização e gestão da conexão">
          {owner.data.owner_id === membership.member_id && owner.data.mode === env.PLUGGY_MODE && (
            <ConnectionStateForm
              connectionId={connectionId}
              version={owner.data.version}
              status={owner.data.status}
              configured={configured}
            />
          )}
          {owner.data.owner_id === membership.member_id &&
            canRead &&
            owner.data.mode === env.PLUGGY_MODE &&
            configured && (
              <ImportForm
                connectionId={connectionId}
                version={owner.data.version}
                accounts={aliases.data
                  .filter((ref) => ref.valid_until === null)
                  .map((ref) => ({
                    id: ref.id,
                    name: accountName(ref.account_id),
                    type: catalog.accounts.find((account) => account.id === ref.account_id)!.type,
                  }))}
                from={from}
                to={today}
              />
            )}
          {owner.data.mode === env.PLUGGY_MODE &&
            (!jobs.error && syncJobs.success ? (
              <SyncControls
                connectionId={connectionId}
                version={owner.data.version}
                canRequest={owner.data.owner_id === membership.member_id && configured && canRead}
                canResume={owner.data.owner_id === membership.member_id && configured && canRead}
                jobs={syncJobs.data}
              />
            ) : (
              <p role="alert">
                Não foi possível consultar a situação da sincronização. Seu histórico permanece
                disponível.
              </p>
            ))}
        </FormPanel>
      )}
      <h3>Movimentações importadas</h3>
      {entries.data.length === 0 ? (
        <CollectionState state="empty" />
      ) : (
        <ul className="purchase-list" data-testid="imported-transactions">
          {entries.data.map((entry) => (
            <li key={entry.transaction_id}>
              <h4>{entry.description}</h4>
              <p className="financial-value">
                <MoneyValue cents={entry.cents} />
              </p>
              <p>
                Origem física preservada · versão {entry.origin_version}
                {entry.origin_transaction_id !== entry.canonical_id
                  ? ' · Associada a outra identidade ativa'
                  : ''}
              </p>
              <Link
                className="action-link icon-action"
                href={`/app/lancamentos/${entry.origin_transaction_id}?${shell}`}
                aria-label="Ver origem física"
                title="Ver origem física"
              >
                <Icon name="eye" />
              </Link>
              {entry.canonical_id !== entry.origin_transaction_id && (
                <Link
                  className="action-link icon-action"
                  href={`/app/lancamentos/${entry.canonical_id}?${shell}`}
                  aria-label="Ver identidade ativa"
                  title="Ver identidade ativa"
                >
                  <Icon name="eye" />
                </Link>
              )}
              <p>
                {accountName(entry.account_id)} · {formatCivil(entry.civil_date)} ·{' '}
                {entry.direction === 'OUT' ? 'Saída' : 'Entrada'}.
              </p>
              <p>
                {entry.status === 'PENDING'
                  ? 'Pendente no banco ou cartão'
                  : 'Registrado pela integração'}{' '}
                · Pagamento ainda não conciliado.
              </p>

              {entry.cents === null && <p>Valor em reais pendente; sem conversão automática.</p>}
              {entry.needs_review && (
                <p role="status">
                  Dados da origem precisam de revisão; o registro anterior foi preservado.
                </p>
              )}
              <details className="disclosure">
                <summary>Dados de origem</summary>
                <p>
                  Valor original:{' '}
                  <MoneyValue cents={entry.original_cents} currency={entry.original_currency} />.
                </p>
                <p className="[overflow-wrap:anywhere]">
                  Data original: {entry.source_date_raw}.{' '}
                  {entry.date_semantic === 'INSTANT'
                    ? 'Horário convertido para Fortaleza.'
                    : 'Data civil preservada.'}
                </p>
              </details>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        label="Paginação das movimentações importadas"
        page={page}
        last={last}
        count={transactions.count}
        href={(next) => href(next, billsPage)}
      />
      <h3>Faturas importadas</h3>
      <p>
        Totais e pagamentos informados pela integração não substituem a classificação das compras ou
        a conciliação do casal.
      </p>
      {invoices.data.length === 0 ? (
        <CollectionState state="empty" />
      ) : (
        <ul className="purchase-list">
          {invoices.data.map((bill) => (
            <li key={bill.id}>
              <h4>
                {accountName(bill.account_id)} · vencimento{' '}
                {bill.data.dueDate ? formatCivil(bill.data.dueDate) : 'Não informado'}
              </h4>
              <p>
                Fechamento:{' '}
                {bill.data.closingDate ? formatCivil(bill.data.closingDate) : 'Não informado'}.
              </p>
              <p>
                Total informado:{' '}
                <MoneyValue cents={bill.data.originalTotalCents} currency={bill.data.currency} />.
              </p>
              <p>
                Pagamentos informados:{' '}
                {bill.data.payments === null
                  ? 'Cobertura não informada'
                  : bill.data.payments.length}
                . Encargos:{' '}
                {bill.data.financeCharges === null
                  ? 'Cobertura não informada'
                  : bill.data.financeCharges.length}
                .
              </p>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        label="Paginação das faturas importadas"
        page={billsPage}
        last={lastBills}
        count={bills.count}
        href={(next) => href(page, next)}
      />
      <h3>Possíveis coincidências</h3>
      <p>
        Os dois registros permanecem no histórico. Uma coincidência pode representar compras
        diferentes e exige revisão antes de qualquer alteração.
      </p>
      {coincidences.data.length === 0 ? (
        <CollectionState state="empty" />
      ) : (
        <ul className="purchase-list" data-testid="duplicate-candidates">
          {coincidences.data.map((candidate) => (
            <li key={candidate.id}>
              <Link
                className="action-link"
                href={`/app/lancamentos/duplicados/${candidate.id}?${shell}`}
              >
                Comparar e decidir sobre estes registros
              </Link>
              <h4>{accountName(candidate.account_id)}</h4>
              <p>
                {candidate.match_kind === 'ATTRIBUTES'
                  ? 'Mesma data, valor, direção e descrição.'
                  : candidate.match_kind === 'PROVIDER_ID'
                    ? 'Mesmo identificador informado pelo banco.'
                    : 'Mesma referência informada pelo banco.'}
              </p>
              {candidate.matched_value !== null && (
                <p className="[overflow-wrap:anywhere]">Referência: {candidate.matched_value}.</p>
              )}
              <ol className="purchase-components">
                {[candidate.first_record, candidate.second_record].map((record) => (
                  <li key={record.id}>
                    <h5>{record.description}</h5>
                    <p>
                      {formatCivil(record.date)} ·{' '}
                      {record.direction === 'OUT' ? 'Saída' : 'Entrada'} ·{' '}
                      {importSourceLabels[record.source]}.
                    </p>
                    <MoneyValue cents={record.cents} />
                    {record.cents === null && (
                      <p>Valor em reais pendente; sem conversão automática.</p>
                    )}
                    {record.originalCents !== null && (
                      <p>
                        Valor original:{' '}
                        <MoneyValue
                          cents={record.originalCents}
                          currency={record.originalCurrency}
                        />
                        .
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        label="Paginação das possíveis coincidências"
        page={candidatesPage}
        last={lastCandidates}
        count={candidates.count}
        href={(next) => href(page, billsPage, next)}
      />
      <nav aria-label="Navegação do histórico importado" className="flex flex-wrap gap-4">
        <Link
          className="action-link icon-action"
          href="/app/configuracoes/conexoes"
          aria-label="Voltar às conexões"
          title="Voltar às conexões"
        >
          <Icon name="arrow-left" />
        </Link>
        <Link className="action-link" href="/app/configuracoes?tipo=connection.import">
          Histórico das importações
        </Link>
      </nav>
    </section>
  );
}
