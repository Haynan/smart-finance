import { notFound } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Icon } from '@/components/ui/icon';
import { settlementEventSchema } from '@/domain/monthly-settlement';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { SettlementLineDetails } from '../../monthly-settlement-lines';
import { settlementPaymentNavigation } from '../../settlement-query';

export default async function SettlementEventPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [event, people, search] = await Promise.all([
    client.rpc('read_settlement_event', { p_id: id }),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true),
    searchParams,
  ]);
  const result = parseResult(event.error ? null : event.data, settlementEventSchema);
  if (!result.ok && result.code === 'FORBIDDEN') notFound();
  const shell = shellQuery({
    ...search,
    periodo: search.periodo ?? (result.ok ? result.data.line.postingDate.slice(0, 7) : undefined),
  });
  const { backHref, detailQuery } = settlementPaymentNavigation(shell, {
    ...search,
    origem: 'bases',
  });
  const line = result.ok ? result.data.line : null;
  const memberName = (memberId: string) =>
    people.data?.find((member) => member.id === memberId)?.profiles.display_name ??
    'Integrante indisponível';
  return (
    <section className="stack">
      <PageHeader
        title="Lançamento do acerto"
        actions={
          <PrivateLink
            className="action-link icon-action"
            href={backHref}
            aria-label="Voltar às bases do acerto"
          >
            <Icon name="arrow-left" />
          </PrivateLink>
        }
      />
      {result.ok && line && !people.error ? (
        <ContentPanel title={line.description}>
          <div className="stack">
            <p>Versão {line.version}</p>
            <SettlementLineDetails
              line={line}
              names={[memberName(result.data.members[0]), memberName(result.data.members[1])]}
            />
            {line.kind.startsWith('REIMBURSEMENT_') && (
              <PrivateLink
                className="action-link"
                href={`/app/acerto/reembolsos/${line.referenceId}?${shell}`}
              >
                Ver reembolso do casal
              </PrivateLink>
            )}
            {line.reversesId && (
              <PrivateLink
                className="action-link"
                href={`/app/acerto/bases/${line.reversesId}?${detailQuery}`}
              >
                Ver lançamento original
              </PrivateLink>
            )}
          </div>
        </ContentPanel>
      ) : (
        <CollectionState state="error" />
      )}
    </section>
  );
}
