import { CollectionState } from '@/components/collection-state';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { formatPeriod } from '@/domain/dates/civil';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { periodClosureSchema } from '@/domain/period-closure';
import { PeriodClosureEditor } from './period-closure-editor';

export default async function PeriodClosingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const month =
    typeof search.periodo === 'string'
      ? search.periodo
      : new Intl.DateTimeFormat('sv-SE', {
          year: 'numeric',
          month: '2-digit',
          timeZone: TIME_ZONE,
        }).format(new Date());
  const selected = incomePeriod.safeParse(`${month}-01`);
  if (!selected.success) {
    return (
      <section className="stack">
        <PageHeader title="Fechamento da competência" />
        <p role="alert">Use o campo Período para selecionar uma competência válida.</p>
      </section>
    );
  }
  const period = selected.data;
  const shell = shellQuery({ ...search, periodo: month });
  const [response, people] = await Promise.all([
    client.rpc('read_period_closure', { p_period: period }),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true),
  ]);
  const result = parseResult(response.error ? null : response.data, periodClosureSchema);
  const closure = result.ok && result.data.period === period ? result.data : null;
  const members = closure?.snapshot?.settlement.members;
  const names: [string, string] = ['Integrante A', 'Integrante B'];
  for (const index of [0, 1] as const) {
    const name = people.data?.find(({ id }) => id === members?.[index])?.profiles.display_name;
    if (name) names[index] = name;
  }

  return (
    <section className="stack">
      <PageHeader
        title="Fechamento da competência"
        description={`Competência ${formatPeriod(month)}`}
        actions={
          <PrivateLink className="action-link" href={`/app/acerto?${shell}`}>
            Voltar ao acerto
          </PrivateLink>
        }
      />
      {closure ? (
        <PeriodClosureEditor key={period} closure={closure} names={names} shell={shell} />
      ) : (
        <CollectionState state="error" />
      )}
    </section>
  );
}
