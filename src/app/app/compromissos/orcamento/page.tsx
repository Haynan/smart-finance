import { redirect } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { ContentPanel, PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { formatPeriod } from '@/domain/dates/civil';
import { monthlyPlanSchema } from '@/domain/monthly-plan';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { MonthlyCashSummary } from './monthly-cash-summary';
import { ExpectedIncomes, MonthlyCategories } from './monthly-plan-collections';
import { MonthlyPlanForm } from './monthly-plan-form';
import { budgetHref, budgetPage } from './monthly-plan-query';

export default async function Budget({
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
  const validPeriod = incomePeriod.safeParse(`${month}-01`);
  if (!validPeriod.success) {
    return (
      <section className="stack">
        <PageHeader title="Orçamento" />
        <p role="alert">Use o campo Período para selecionar um mês válido.</p>
      </section>
    );
  }
  const period = validPeriod.data;
  const household = membership.household_id;
  const shell = shellQuery({ ...search, periodo: month });
  const page = budgetPage(search.pagina);
  const incomesPage = budgetPage(search.receitasPagina);
  const incomeId = z.uuid().safeParse(search.receita).data ?? null;
  const pageSize = 20;
  const incomeColumns = 'id,description,expected_on,cents,version';
  const [report, catalog, limits, incomes, selected, closure] = await Promise.all([
    client.rpc('read_monthly_plan', { p_period: period, p_page: page }),
    client
      .from('categories_read')
      .select('id,name', { count: 'exact' })
      .eq('household_id', household)
      .eq('archived', false)
      .in('kind', ['CONSUMPTION', 'UNDECOMPOSED'])
      .order('name')
      .order('id'),
    client
      .from('monthly_limits_read')
      .select('category_id,limit_cents,version', { count: 'exact' })
      .eq('household_id', household)
      .eq('period', period),
    client
      .from('expected_incomes_read')
      .select(incomeColumns, { count: 'exact' })
      .eq('household_id', household)
      .eq('period', period)
      .order('expected_on')
      .order('id')
      .range((incomesPage - 1) * pageSize, incomesPage * pageSize - 1),
    incomeId
      ? client
          .from('expected_incomes_read')
          .select(incomeColumns)
          .eq('household_id', household)
          .eq('id', incomeId)
          .maybeSingle()
      : null,
    client
      .from('period_closures')
      .select('id')
      .eq('household_id', household)
      .eq('period', period)
      .is('reopened_at', null)
      .maybeSingle(),
  ]);
  const response = parseResult(report.data, monthlyPlanSchema);
  const plan =
    !report.error && response.ok && response.data.period === period ? response.data : null;
  const last = Math.max(1, Math.ceil((plan?.categories.total ?? 0) / pageSize));
  const incomesLast = Math.max(1, Math.ceil((incomes.count ?? 0) / pageSize));
  const validPage = plan ? Math.min(page, last) : page;
  const validIncomesPage =
    !incomes.error && incomes.count !== null ? Math.min(incomesPage, incomesLast) : incomesPage;
  if (validPage !== page || validIncomesPage !== incomesPage)
    redirect(budgetHref(shell, validPage, validIncomesPage, incomeId));

  const allLimits = new Map(limits.data?.map((limit) => [limit.category_id, limit]));
  // shortcut: o seletor usa o catálogo completo; exigir busca paginada quando exceder o limite da API.
  const categories =
    !catalog.error &&
    !limits.error &&
    catalog.count === catalog.data?.length &&
    limits.count === limits.data?.length &&
    limits.data.every(({ limit_cents }) => limit_cents !== null)
      ? catalog.data.map((row) => ({
          ...row,
          limitCents: allLimits.get(row.id)?.limit_cents ?? null,
          limitVersion: allLimits.get(row.id)?.version ?? null,
        }))
      : null;
  const incomeRows = incomes.data?.flatMap(({ id, description, expected_on, cents, version }) =>
    cents === null ? [] : [{ id, description, expectedOn: expected_on, cents, version }],
  );
  const selectedRow = selected?.data;
  const edit =
    selectedRow && selectedRow.cents !== null
      ? {
          id: selectedRow.id,
          description: selectedRow.description,
          expectedOn: selectedRow.expected_on,
          cents: selectedRow.cents,
          version: selectedRow.version,
        }
      : null;
  const editable = !closure.error && !closure.data;
  return (
    <section className="stack">
      <PageHeader
        title="Orçamento"
        description={formatPeriod(month)}
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar aos compromissos"
            title="Voltar aos compromissos"
          >
            <PrivateLink href={`/app/compromissos?${shell}`}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {closure.error ? (
        <p role="alert">A consulta de fechamento está indisponível. Tente novamente para editar.</p>
      ) : (
        closure.data && <p role="status">Competência fechada. Alterações exigem reabertura.</p>
      )}
      <ContentPanel title="Planejamento de caixa">
        {plan ? (
          <MonthlyCashSummary
            plan={{
              cash: plan.cash,
              confirmedIncomeCents: plan.confirmedIncomeCents,
              expectedIncomeCents: plan.expectedIncomeCents,
            }}
          />
        ) : (
          <CollectionState state="error" />
        )}
      </ContentPanel>
      <ContentPanel title="Consumo por competência" flush>
        {!plan ? (
          <CollectionState state="error" />
        ) : !plan.categories.rows.length ? (
          <p className="collection-state" role="status">
            Sem consumo ou limites cadastrados nesta competência.
          </p>
        ) : (
          <MonthlyCategories
            rows={plan.categories.rows}
            pagination={{
              page,
              pageSize,
              total: plan.categories.total,
              previousHref: page > 1 ? budgetHref(shell, page - 1, incomesPage, incomeId) : null,
              nextHref: page < last ? budgetHref(shell, page + 1, incomesPage, incomeId) : null,
            }}
          />
        )}
      </ContentPanel>
      {editable && (
        <ContentPanel title="Limite mensal">
          {!categories ? (
            <CollectionState state="error" />
          ) : !categories.length ? (
            <>
              <p role="status">Cadastre uma categoria de consumo para definir um limite.</p>
              <PrivateLink className="action-link" href={`/app/contas?${shell}`}>
                Ver contas e categorias
              </PrivateLink>
            </>
          ) : (
            <MonthlyPlanForm
              key={period}
              period={period}
              shell={shell}
              entry={{ kind: 'LIMIT', categories }}
            />
          )}
        </ContentPanel>
      )}
      <ContentPanel title="Receitas previstas" flush>
        {incomes.error || incomes.count === null || incomeRows?.length !== incomes.data?.length ? (
          <CollectionState state="error" />
        ) : !incomeRows?.length ? (
          <p className="collection-state" role="status">
            Nenhuma receita prevista lançada nesta competência.
          </p>
        ) : (
          <ExpectedIncomes
            rows={incomeRows}
            editable={editable}
            shell={shell}
            categoryPage={page}
            pagination={{
              page: incomesPage,
              pageSize,
              total: incomes.count,
              previousHref:
                incomesPage > 1 ? budgetHref(shell, page, incomesPage - 1, incomeId) : null,
              nextHref:
                incomesPage < incomesLast
                  ? budgetHref(shell, page, incomesPage + 1, incomeId)
                  : null,
            }}
          />
        )}
      </ContentPanel>
      {editable && (
        <ContentPanel
          title={incomeId ? 'Editar receita prevista' : 'Receita prevista'}
          actions={
            incomeId && (
              <Button asChild variant="outline">
                <PrivateLink href={budgetHref(shell, page, incomesPage, null)}>
                  Nova receita
                </PrivateLink>
              </Button>
            )
          }
        >
          {incomeId && !edit ? (
            <CollectionState state="error" />
          ) : (
            <MonthlyPlanForm
              key={`${period}:${incomeId ?? 'new'}`}
              period={period}
              shell={shell}
              entry={{ kind: 'INCOME', current: edit }}
            />
          )}
        </ContentPanel>
      )}
    </section>
  );
}
