import { notFound, redirect } from 'next/navigation';
import { z } from 'zod';
import { AuditHistory } from '@/components/audit-history';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { debtAgreementSchema } from '@/domain/debt-agreement';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { readLoanPage } from '../../loan-pagination';
import { previewDebtAgreement, recordDebtAgreement } from './actions';
import { DebtAgreementEditor } from './debt-agreement-editor';

export default async function DebtAgreementPage({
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
  const page = readLoanPage(search.pagina);
  const base = '/app/compromissos/terceiros';
  const href = (number: number) => {
    const query = new URLSearchParams(shell);
    if (number > 1) query.set('pagina', String(number));
    return `${base}/acordos/${id}${query.size ? '?' + query.toString() : ''}`;
  };
  const [read, history, people] = await Promise.all([
    client.rpc('read_debt_agreement', { p_debt_id: id }),
    client
      .from('audit_events')
      .select('id,action,reason,created_at,reverses', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .eq('entity_id', id)
      .in('action', ['debt.renegotiate', 'debt.forgive', 'debt.cancel'])
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range((page - 1) * 5, page * 5 - 1),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true),
  ]);
  const result = parseResult(read.error ? null : read.data, debtAgreementSchema);
  if (!result.ok && result.code === 'FORBIDDEN') notFound();
  const source = result.ok && result.data.id === id ? result.data : null;
  const last = Math.max(1, Math.ceil((history.count ?? 0) / 5));
  if (source && !history.error && history.count !== null && page > last) redirect(href(last));
  const names = source?.members.map(
    (memberId) => people.data?.find(({ id }) => id === memberId)?.profiles.display_name,
  );
  const debtPath = source
    ? `${base}${source.kind === 'THIRD_PARTY_CARD' ? '/cartoes' : ''}/${id}`
    : base;
  const debtHref = debtPath + (shell ? '?' + shell : '');
  return (
    <section className="stack">
      <PageHeader
        title="Acordos da dívida"
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar à dívida"
            title="Voltar à dívida"
          >
            <PrivateLink href={debtHref}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {!source ? (
        <CollectionState state="error" />
      ) : (
        <>
          {names?.[0] && names[1] && !people.error ? (
            <DebtAgreementEditor
              source={source}
              names={[names[0], names[1]]}
              debtHref={debtHref}
              previewAction={previewDebtAgreement}
              recordAction={recordDebtAgreement}
            />
          ) : (
            <CollectionState state="error" />
          )}
          <ContentPanel title="Histórico de acordos">
            {history.error || history.count === null || !history.data ? (
              <CollectionState state="error" />
            ) : history.data.length === 0 ? (
              <p role="status">Nenhuma alteração no acordo.</p>
            ) : (
              <AuditHistory
                rows={history.data}
                page={page}
                total={history.count}
                previousHref={page > 1 ? href(page - 1) : null}
                nextHref={page < last ? href(page + 1) : null}
                returnHref={href(page)}
              />
            )}
          </ContentPanel>
        </>
      )}
    </section>
  );
}
