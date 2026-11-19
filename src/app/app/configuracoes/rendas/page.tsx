import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { incomeBasisSchema, incomePeriod, incomeSchema } from '@/domain/money/income';
import { formatPeriod } from '@/domain/dates/civil';
import { CollectionState } from '@/components/collection-state';
import { IncomeEditor, IncomeSummary } from './income-editor';

export default async function IncomePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const today = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    timeZone: 'America/Fortaleza',
  }).format(new Date());
  const raw = typeof search.periodo === 'string' ? search.periodo : today;
  const parsed = incomePeriod.safeParse(`${raw}-01`);
  if (!parsed.success)
    return (
      <section className="section-group stack">
        <PageHeader title="Rendas por competência" />
        <p role="alert">Competência inválida. Use o campo Período no formato MM/aaaa.</p>
        <Link className="action-link" href="/app/configuracoes/rendas">
          Usar competência atual
        </Link>
      </section>
    );
  const period = parsed.data;
  const [people, records, basisResponse, closure] = await Promise.all([
    client
      .from('household_members')
      .select('id,member_order,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true)
      .order('member_order'),
    client
      .from('income_periods_read')
      .select('member_id,period,cents,confirmed,version')
      .eq('household_id', membership.household_id)
      .eq('period', period),
    client.rpc('read_income_basis', { p_period: period, p_projection: raw > today }),
    client
      .from('period_closures')
      .select('id')
      .eq('household_id', membership.household_id)
      .eq('period', period)
      .is('reopened_at', null)
      .maybeSingle(),
  ]);
  const rows = incomeSchema.array().safeParse(
    records.data?.map((row) => ({
      memberId: row.member_id,
      period: row.period,
      cents: row.cents,
      confirmed: row.confirmed,
      version: row.version,
    })),
  );
  const basis = incomeBasisSchema.safeParse(basisResponse.data);
  if (
    people.error ||
    records.error ||
    basisResponse.error ||
    closure.error ||
    people.data?.length !== 2 ||
    !rows.success ||
    !basis.success
  )
    return (
      <section className="section-group stack">
        <PageHeader title="Rendas por competência" />
        <CollectionState state="error" />
      </section>
    );
  const members: [string, string] = [people.data[0].id, people.data[1].id];
  const names: [string, string] = [
    people.data[0].profiles.display_name,
    people.data[1].profiles.display_name,
  ];
  return (
    <div className="income-page">
      <PageHeader
        title="Rendas por competência"
        description={`Competência ${formatPeriod(raw)}`}
        actions={
          <div className="page-actions">
            <Link
              className="action-link icon-action"
              href="/app/configuracoes"
              aria-label="Voltar às configurações"
              title="Voltar às configurações"
            >
              <Icon name="arrow-left" />
            </Link>
            <Link
              className="action-link"
              href={`/app/configuracoes?tipo=income.confirm&periodo=${raw}`}
            >
              Histórico de rendas
            </Link>
          </div>
        }
      />
      <IncomeSummary basis={basis.data} names={names} closed={!!closure.data} />
      <details className="disclosure">
        <summary>Como funciona</summary>
        <p>Renda bancária ou do onboarding não confirma o rateio. Revise cada integrante.</p>
      </details>
      {closure.data && (
        <div className="stack">
          <p role="status">Competência fechada. Alterações exigem reabertura justificada.</p>
          <Link className="action-link" href={`/app/acerto/fechamento?periodo=${raw}`}>
            Ver fechamento da competência
          </Link>
        </div>
      )}
      <div className="income-cards">
        {people.data.map((person, index) => (
          <IncomeEditor
            key={`${person.id}:${period}`}
            memberId={person.id}
            name={names[index]}
            period={period}
            row={rows.data.find((row) => row.memberId === person.id) ?? null}
            rows={rows.data}
            members={members}
            locked={!!closure.data}
          />
        ))}
      </div>
    </div>
  );
}
