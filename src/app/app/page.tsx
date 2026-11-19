import { CollectionState } from '@/components/collection-state';
import { BasisPointsValue, MoneyValue } from '@/components/financial-fields';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { PrivateLink as Link } from '@/components/private-link';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { financialReportSchema } from '@/domain/financial-report';
import { incomePeriod } from '@/domain/money/income';
import { closureCheckLabels, type ClosureCheckKind } from '@/domain/period-closure';
import { privatePage } from '@/server/auth/access';
import { shellQuery } from '@/domain/navigation';
import { parseResult } from '@/server/commands/result';

const priorities = [
  'UNCLASSIFIED',
  'FUNDING',
  'DIFFERENCES',
  'REPORTED',
  'BANK_EXCESS',
  'CARD_EXCESS',
  'REIMBURSEMENT_EXCESS',
  'REIMBURSEMENTS',
  'PROVISIONAL',
  'INCOME',
  'OPEN_OBLIGATIONS',
] as const;
const reviewPaths: Record<(typeof priorities)[number], string> = {
  UNCLASSIFIED: '/app/lancamentos',
  FUNDING: '/app/compromissos',
  DIFFERENCES: '/app/conciliacao',
  REPORTED: '/app/conciliacao',
  BANK_EXCESS: '/app/conciliacao',
  CARD_EXCESS: '/app/contas/faturas',
  REIMBURSEMENT_EXCESS: '/app/acerto/reembolsos',
  REIMBURSEMENTS: '/app/acerto/reembolsos',
  PROVISIONAL: '/app/acerto',
  INCOME: '/app/configuracoes/rendas',
  OPEN_OBLIGATIONS: '/app/compromissos/calendario',
};
const duesPaths = {
  OBLIGATION: '/app/compromissos',
  OCCURRENCE: '/app/compromissos/calendario',
  CARD_BILL: '/app/contas/faturas',
};

export default async function PrivateHome({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client } = await privatePage();
  const search = await searchParams;
  const defaultMonth = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    timeZone: TIME_ZONE,
  }).format(new Date());
  const month = typeof search.periodo === 'string' ? search.periodo : defaultMonth;
  const period = incomePeriod.safeParse(`${month}-01`);
  const shell = shellQuery(search);
  const context = shell ? `?${shell}` : '';
  const reportContext = shellQuery({ ...search, periodo: period.success ? month : defaultMonth });
  const response = period.success
    ? await client.rpc('read_financial_report', { p_period: period.data, p_page: 1 })
    : null;
  const parsed = parseResult(response?.error ? null : response?.data, financialReportSchema);
  const data =
    parsed.ok && period.success && parsed.data.period === period.data ? parsed.data : null;
  const report = data?.report;
  const pending = new Map<ClosureCheckKind, number>(
    report?.pending.filter(({ count }) => count > 0).map(({ kind, count }) => [kind, count]),
  );
  const reviews = priorities.filter((kind) => pending.has(kind));
  return (
    <div className="stack">
      <PageHeader
        title="Visão geral"
        description={
          period.success
            ? `Competência ${formatPeriod(month)}${data?.basis === 'CLOSED' ? ' · Fechada' : ''}`
            : undefined
        }
        actions={
          <Link className="action-link" href={`/app/relatorios?${reportContext}`}>
            Ver relatórios
          </Link>
        }
      />
      {!period.success && <p role="alert">Selecione uma competência válida no campo Período.</p>}
      {period.success && !data && <CollectionState state="error" />}
      {data?.basis === 'LEGACY' && (
        <p role="status">
          Este fechamento foi registrado antes de os indicadores estarem disponíveis.
        </p>
      )}
      {report && (
        <>
          <section className="summary-grid" aria-label="Indicadores principais">
            {(
              [
                ['Despesas da competência', report.competence.expensesCents],
                ['Pagamentos confirmados', report.competence.paidCents],
                ['Dívida externa em aberto', report.settlement?.externalOpenCents ?? null],
              ] as const
            ).map(([label, cents]) => (
              <ContentPanel key={label} title={label}>
                <div className="financial-value">
                  <MoneyValue cents={cents} />
                </div>
              </ContentPanel>
            ))}
            <ContentPanel title="Renda comprometida">
              <p className="font-semibold">
                <BasisPointsValue points={report.income.committedBasisPoints} />
              </p>
              {report.income.committedBasisPoints === null && (
                <p>
                  {report.income.status === 'CONFIRMED'
                    ? 'Há vencimentos sem valor.'
                    : 'A renda confirmada precisa ser maior que zero.'}
                </p>
              )}
            </ContentPanel>
          </section>
          <div className="summary-grid">
            <ContentPanel title="Pendências prioritárias">
              {reviews.length > 0 ? (
                <ul className="stack">
                  {reviews.slice(0, 5).map((kind) => (
                    <li key={kind}>
                      <Link className="action-link" href={`${reviewPaths[kind]}?${reportContext}`}>
                        {closureCheckLabels[kind]} ({pending.get(kind)})
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>Nenhuma pendência nesta competência.</p>
              )}
              {reviews.length > 5 && (
                <Link className="action-link" href={`/app/acerto/fechamento?${reportContext}`}>
                  Ver todas as pendências
                </Link>
              )}
            </ContentPanel>
            <ContentPanel title="Próximos vencimentos">
              {report.upcoming.rows.length > 0 ? (
                <ul className="purchase-list">
                  {report.upcoming.rows.map((due) => (
                    <li className="stack" key={due.id}>
                      <Link
                        className="action-link"
                        href={`${duesPaths[due.kind]}/${due.id}?${reportContext}`}
                      >
                        {due.description}
                      </Link>
                      <p>
                        {formatCivil(due.dueDate)} · <MoneyValue cents={due.openCents} />
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>Nenhum próximo vencimento nesta competência.</p>
              )}
              {report.upcoming.total > report.upcoming.rows.length && (
                <Link
                  className="action-link"
                  href={`/app/compromissos/calendario?${reportContext}`}
                >
                  Ver calendário
                </Link>
              )}
            </ContentPanel>
            <ContentPanel title="Acerto do casal">
              {report.settlement ? (
                <>
                  <p>Saldo confirmado</p>
                  <div className="financial-value">
                    <MoneyValue cents={report.settlement.endingCredit[0].replace(/^-/, '')} />
                  </div>
                  <Link className="action-link" href={`/app/acerto?${reportContext}`}>
                    Consultar acerto
                  </Link>
                </>
              ) : (
                <>
                  <p>O acerto fica disponível com dois integrantes.</p>
                  <Link className="action-link" href="/onboarding">
                    Configurar participantes
                  </Link>
                </>
              )}
            </ContentPanel>
          </div>
        </>
      )}
      <nav className="page-actions" aria-label="Atalhos financeiros">
        <Link className="action-link" href={`/app/lancamentos${context}`}>
          Revisar lançamentos
        </Link>
        <Link className="action-link" href={`/app/compromissos${context}`}>
          Consultar compromissos
        </Link>
        {!report && (
          <Link className="action-link" href={`/app/acerto${context}`}>
            Consultar acerto
          </Link>
        )}
      </nav>
    </div>
  );
}
