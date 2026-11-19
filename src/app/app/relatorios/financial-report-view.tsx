import { BasisPointsValue, MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type { FinancialReport } from '@/domain/financial-report';
import { closureCheckLabels } from '@/domain/period-closure';
import { MonthlyCashSummary } from '../compromissos/orcamento/monthly-cash-summary';
import { ReportCategories } from './report-categories';
import { ReportNavigation, type ReportMode } from './report-navigation';

type Report = NonNullable<FinancialReport['report']>;

function Amount({ label, cents }: { label: string; cents: string | null }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <MoneyValue cents={cents} />
      </dd>
    </div>
  );
}

function CompetenceSummary({ report }: { report: Report }) {
  const { competence, income, punctuality } = report;
  const incomeStatus = {
    CONFIRMED: 'Renda confirmada',
    PROJECTED: 'Renda projetada',
    ZERO: 'Renda confirmada igual a zero',
    MISSING: 'Renda ausente',
  }[income.status];
  return (
    <>
      <ContentPanel
        title="Contas previstas e pagas"
        description="Valores das obrigações na competência selecionada."
      >
        <dl className="summary-grid">
          <Amount label="Valor esperado" cents={competence.expectedCents} />
          <Amount label="Pago conciliado" cents={competence.paidCents} />
          <Amount label="Saldo em aberto" cents={competence.unpaidCents} />
          <Amount label="Pagamento não localizado" cents={competence.notLocatedCents} />
          <Amount label="Gastos apurados" cents={competence.expensesCents} />
          {competence.unknownCount > 0 && (
            <div>
              <dt>Obrigações sem valor conhecido</dt>
              <dd>{competence.unknownCount}</dd>
            </div>
          )}
        </dl>
      </ContentPanel>
      <ContentPanel title="Ajustes e diferenças">
        <div className="stack">
          <dl className="summary-grid">
            <Amount label="Custo evitável bruto" cents={competence.avoidableCents} />
            <Amount label="Descontos confirmados" cents={competence.discountCents} />
            <Amount label="Reajustes" cents={competence.adjustmentCents} />
            <Amount label="Diferenças sem explicação" cents={competence.unexplainedCents} />
            {competence.unexplainedCount > 0 && (
              <div>
                <dt>Registros a esclarecer</dt>
                <dd>{competence.unexplainedCount}</dd>
              </div>
            )}
          </dl>
          <details className="disclosure">
            <summary>Como os ajustes são apurados</summary>
            <p>
              O custo evitável bruto soma apenas encargos confirmados como evitáveis. Descontos,
              reajustes e diferenças em revisão têm totais próprios.
            </p>
          </details>
        </div>
      </ContentPanel>
      <ContentPanel title="Renda e pontualidade">
        <div className="stack">
          <p>
            {incomeStatus}
            {income.sourcePeriod && ` · Base de ${formatPeriod(income.sourcePeriod.slice(0, 7))}`}
          </p>
          <dl className="summary-grid">
            <Amount label="Renda considerada" cents={income.consideredCents} />
            <div>
              <dt>Renda comprometida</dt>
              <dd>
                <BasisPointsValue points={income.committedBasisPoints} />
              </dd>
            </div>
            <div>
              <dt>Obrigações quitadas no prazo</dt>
              <dd>{`${punctuality.onTime} de ${punctuality.eligible} ${punctuality.eligible === 1 ? 'obrigação elegível' : 'obrigações elegíveis'}`}</dd>
            </div>
          </dl>
          <details className="disclosure">
            <summary>Critérios de renda e pontualidade</summary>
            <ul className="grid list-disc gap-1 pl-5">
              <li>
                O comprometimento divide as saídas conhecidas e estimadas pela renda positiva
                confirmada no mês.
              </li>
              <li>
                A pontualidade usa obrigações quitadas com vencimento conhecido e data confirmada do
                último pagamento.
              </li>
            </ul>
          </details>
        </div>
      </ContentPanel>
    </>
  );
}

function CashSummary({ report, shell }: { report: Report; shell: string }) {
  const { cash, income, projection } = report;
  return (
    <>
      <ContentPanel
        title="Fluxo de caixa"
        description="Movimentos efetivos pela data de caixa. O valor líquido usa entradas e saídas externas."
      >
        <div className="stack">
          <dl className="summary-grid">
            <Amount label="Entradas efetivas" cents={cash.inCents} />
            <Amount label="Saídas efetivas" cents={cash.outCents} />
            <Amount label="Variação de caixa" cents={cash.netCents} />
            <Amount label="Entradas de transferências internas" cents={cash.internalInCents} />
            <Amount label="Saídas de transferências internas" cents={cash.internalOutCents} />
          </dl>
          <PrivateLink className="action-link" href={`/app/lancamentos?${shell}`}>
            Consultar movimentos de caixa
          </PrivateLink>
          <details className="disclosure">
            <summary>Cartão e financiamento no caixa</summary>
            <p>
              O pagamento da fatura entra na data da saída. O principal do empréstimo aparece nos
              vencimentos de financiamento da projeção.
            </p>
          </details>
        </div>
      </ContentPanel>
      <ContentPanel title="Projeção de caixa">
        <MonthlyCashSummary
          plan={{
            cash: projection,
            confirmedIncomeCents: income.confirmedCents,
            expectedIncomeCents: projection.expectedIncomeCents,
          }}
        />
      </ContentPanel>
    </>
  );
}

const dueRoutes = {
  OBLIGATION: '/app/compromissos',
  OCCURRENCE: '/app/compromissos/calendario',
  CARD_BILL: '/app/contas/faturas',
} as const;
const endingRoutes = {
  RECURRENCE: '/app/compromissos/recorrencias',
  CASH_LOAN: '/app/compromissos/terceiros',
  THIRD_PARTY_CARD: '/app/compromissos/terceiros/cartoes',
  CARD_PURCHASE: '/app/contas/parcelamentos',
} as const;

function Schedules({ report, shell }: { report: Report; shell: string }) {
  const schedules = [
    {
      title: 'Próximos vencimentos',
      empty: 'Nenhum vencimento em aberto na competência.',
      listHref: '/app/compromissos/calendario',
      total: report.upcoming.total,
      rows: report.upcoming.rows.map((item) => ({
        ...item,
        date: item.dueDate,
        href: `${dueRoutes[item.kind]}/${item.id}`,
      })),
    },
    {
      title: 'Fim de parcelas',
      empty: 'Nenhum encerramento previsto na competência.',
      listHref: '/app/compromissos/terceiros',
      total: report.ending.total,
      rows: report.ending.rows.map((item) => ({
        ...item,
        date: item.lastDueDate,
        href: `${endingRoutes[item.kind]}/${item.id}`,
      })),
    },
  ];
  return (
    <div className="summary-grid">
      {schedules.map(({ title, empty, listHref, total, rows }) => (
        <ContentPanel key={title} title={title}>
          <div className="stack">
            {rows.length === 0 ? (
              <p>{empty}</p>
            ) : (
              <ul className="purchase-list">
                {rows.map((item) => (
                  <li key={`${item.kind}:${item.id}`} className="stack">
                    <PrivateLink
                      className="action-link wrap-anywhere"
                      href={`${item.href}?${shell}`}
                    >
                      {item.description}
                    </PrivateLink>
                    <p>
                      {formatCivil(item.date)} · Em aberto <MoneyValue cents={item.openCents} />
                    </p>
                  </li>
                ))}
              </ul>
            )}
            {total > rows.length && (
              <p>
                {rows.length} de {total} registros.
              </p>
            )}
            <PrivateLink className="action-link" href={`${listHref}?${shell}`}>
              Consultar {title.toLowerCase()}
            </PrivateLink>
          </div>
        </ContentPanel>
      ))}
    </div>
  );
}

export function FinancialReportView({
  data,
  mode,
  names,
  shell,
}: {
  data: FinancialReport;
  mode: ReportMode;
  names: [string, string];
  shell: string;
}) {
  const report = data.report;
  return (
    <>
      <ReportNavigation mode={mode} shell={shell} />
      {data.basis === 'CLOSED' && <p className="status">Competência fechada · dados do snapshot</p>}
      {!report ? (
        <p role="status">Dados detalhados indisponíveis para este fechamento.</p>
      ) : mode === 'caixa' ? (
        <CashSummary report={report} shell={shell} />
      ) : (
        <>
          <CompetenceSummary report={report} />
          <ReportCategories categories={data.categories} period={data.period} shell={shell} />
          <ContentPanel
            title="Acerto e dívidas"
            actions={
              report.settlement && (
                <PrivateLink className="action-link" href={`/app/acerto?${shell}`}>
                  Ver acerto
                </PrivateLink>
              )
            }
          >
            {report.settlement ? (
              <dl className="summary-grid">
                <Amount
                  label={`Crédito confirmado de ${names[0]}`}
                  cents={report.settlement.endingCredit[0]}
                />
                <Amount
                  label={`Crédito confirmado de ${names[1]}`}
                  cents={report.settlement.endingCredit[1]}
                />
                <Amount
                  label="Dívida externa em aberto"
                  cents={report.settlement.externalOpenCents}
                />
              </dl>
            ) : (
              <p>O acerto fica disponível com dois integrantes.</p>
            )}
          </ContentPanel>
          <Schedules report={report} shell={shell} />
          {report.pending.length > 0 && (
            <ContentPanel
              title="Pendências do período"
              actions={
                <PrivateLink className="action-link" href={`/app/acerto/fechamento?${shell}`}>
                  Ver checklist
                </PrivateLink>
              }
            >
              <ul className="purchase-list">
                {report.pending.map(({ kind, count, cents }) => (
                  <li key={kind}>
                    {closureCheckLabels[kind]} · {count}
                    {cents !== null && (
                      <>
                        {' '}
                        · <MoneyValue cents={cents} />
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </ContentPanel>
          )}
        </>
      )}
    </>
  );
}
