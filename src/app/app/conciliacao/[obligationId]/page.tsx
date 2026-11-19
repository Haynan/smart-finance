import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { candidatesSchema } from '@/domain/payment-match';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { completeCatalog } from '@/server/manual-catalog';
import { queueHref, readHistory, readPage, targetHref, type Search } from '../reconciliation-query';
import { ReconciliationCandidates } from './reconciliation-candidates';

export default async function ReconciliationDetail({
  params,
  searchParams,
}: {
  params: Promise<{ obligationId: string }>;
  searchParams: Promise<Search>;
}) {
  const { client, membership } = await privatePage();
  const { obligationId } = await params;
  if (!z.uuid().safeParse(obligationId).success) notFound();
  const search = await searchParams;
  const queuePage = readPage(search.pagina);
  const historyPage = readPage(search.historicoPagina);
  const expanded = search.historico === '1';
  const history = readHistory(expanded ? search : {});
  const filters = history.filters;

  async function candidates(mode: 'INITIAL' | 'EXPANDED') {
    const response = await client.rpc('read_payment_candidates', {
      p_obligation_id: obligationId,
      p_mode: mode,
      p_page: mode === 'EXPANDED' ? historyPage : 1,
      ...(mode === 'EXPANDED' && filters?.from ? { p_from: filters.from } : {}),
      ...(mode === 'EXPANDED' && filters?.to ? { p_to: filters.to } : {}),
      ...(mode === 'EXPANDED' && filters?.account ? { p_account_id: filters.account } : {}),
      ...(mode === 'EXPANDED' && filters?.term ? { p_term: filters.term } : {}),
    });
    const result = parseResult(response.error ? null : response.data, candidatesSchema);
    if (!result.ok && result.code === 'FORBIDDEN') notFound();
    return result.ok &&
      result.data.obligation.id === obligationId &&
      result.data.mode === mode &&
      result.data.page === (mode === 'EXPANDED' ? historyPage : 1)
      ? result.data
      : null;
  }
  const mode = expanded && filters ? 'EXPANDED' : 'INITIAL';
  const [response, accounts, people] = await Promise.all([
    candidates(mode),
    completeCatalog((from, to) =>
      client
        .from('accounts_read')
        .select('id,name,type', { count: 'exact' })
        .eq('household_id', membership.household_id)
        .in('type', ['BANK', 'CASH'])
        .order('name')
        .order('id')
        .range(from, to),
    ),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true)
      .order('member_order'),
  ]);
  const data = !response && mode === 'EXPANDED' ? await candidates('INITIAL') : response;
  const shell = shellQuery({
    ...search,
    periodo: search.periodo ?? data?.obligation.dueDate.slice(0, 7),
  });
  const found = response?.mode === 'EXPANDED' ? response : null;
  const searchError = expanded
    ? (history.error ?? (found ? null : 'Não foi possível consultar o histórico. Tente novamente.'))
    : null;
  const last = Math.max(1, Math.ceil((found?.total ?? 0) / (found?.pageSize ?? 20)));
  const searchHref = (page: number) => {
    const url = new URL(targetHref(obligationId, shell, queuePage), 'https://local.invalid');
    url.searchParams.set('historico', '1');
    for (const [key, value] of Object.entries(history.values)) {
      if (value) url.searchParams.set(key, value);
    }
    if (page > 1) url.searchParams.set('historicoPagina', String(page));
    return `${url.pathname}${url.search}`;
  };
  if (found && historyPage > last) redirect(searchHref(last));
  const options = accounts?.filter(
    (account) => data?.obligation.targetKind || account.type === 'BANK',
  );
  const searchKey = JSON.stringify([historyPage, history.values]);
  const members = people.data;
  const selectedPeriod = incomePeriod.safeParse(`${new URLSearchParams(shell).get('periodo')}-01`);
  const allocation =
    !people.error && members?.length === 2 && data
      ? {
          period: selectedPeriod.data ?? `${data.obligation.dueDate.slice(0, 7)}-01`,
          members: [
            { id: members[0].id, name: members[0].profiles.display_name },
            { id: members[1].id, name: members[1].profiles.display_name },
          ] as const,
        }
      : null;
  return (
    <section className="stack">
      <PageHeader
        title="Conferir pagamentos"
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar à conciliação"
            title="Voltar à conciliação"
          >
            <PrivateLink href={queueHref(shell, queuePage)}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {data ? (
        <>
          {!options && (
            <p role="status">
              A lista de contas está indisponível. A busca por data e descrição continua disponível.
            </p>
          )}
          <ReconciliationCandidates
            key={expanded ? searchKey : 'suggestions'}
            obligation={data.obligation}
            suggestions={expanded ? [] : data.rows}
            searchResults={
              found && {
                rows: found.rows,
                pagination: {
                  page: historyPage,
                  pageSize: found.pageSize,
                  total: found.total,
                  previousHref: historyPage > 1 ? searchHref(historyPage - 1) : null,
                  nextHref: historyPage < last ? searchHref(historyPage + 1) : null,
                },
              }
            }
            shell={shell}
            queuePage={queuePage}
            accounts={options ?? []}
            search={history.values}
            searchError={searchError}
            allocation={allocation}
          />
        </>
      ) : (
        <CollectionState state="error" />
      )}
    </section>
  );
}
