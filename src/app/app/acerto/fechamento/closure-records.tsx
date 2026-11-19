import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { formatPeriod } from '@/domain/dates/civil';
import { closureCheckLabels, type PeriodClosure } from '@/domain/period-closure';

const moment = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: TIME_ZONE,
});

export function PeriodClosureSnapshot({
  snapshot,
  names,
  reopened,
}: {
  snapshot: NonNullable<PeriodClosure['snapshot']>;
  names: [string, string];
  reopened: boolean;
}) {
  const { settlement, incomeBasis, checks } = snapshot;
  const exceptions = checks.filter(({ count }) => count > 0);
  const income = {
    confirmed: 'Renda confirmada',
    projection: 'Renda projetada',
    unavailable: 'Renda indisponível',
  }[incomeBasis.status];

  return (
    <ContentPanel title="Snapshot do fechamento">
      <div className="stack">
        {reopened && <p>Valores da última versão fechada.</p>}
        <div className="summary-grid">
          {settlement.members.map((id, i) => (
            <div key={id} className="surface">
              <h3 className="wrap-anywhere">{names[i]}</h3>
              <dl className="purchase-totals">
                {(
                  [
                    ['Saldo anterior', settlement.previousCredit[i]],
                    ['Pagamentos registrados', settlement.confirmed.paid[i]],
                    ['Responsabilidade financiada', settlement.confirmed.responsibility[i]],
                    ['Adiantamento líquido', settlement.confirmed.advance[i]],
                    ['Reembolsos entre integrantes', settlement.confirmed.reimbursed[i]],
                    ['Crédito confirmado', settlement.confirmed.endingCredit[i]],
                    ['Crédito provisório', settlement.provisional.credits[i]],
                  ] as const
                ).map(([label, cents]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>
                      <MoneyValue cents={cents} />
                    </dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </div>
        <section className="stack">
          <h3>{income}</h3>
          {incomeBasis.sourcePeriod && (
            <p>Base de {formatPeriod(incomeBasis.sourcePeriod.slice(0, 7))}</p>
          )}
          {incomeBasis.status === 'unavailable' ? (
            <p>
              {incomeBasis.reason === 'ZERO'
                ? 'Soma das rendas confirmadas igual a zero.'
                : 'Rendas confirmadas insuficientes para o rateio.'}
            </p>
          ) : (
            <dl className="purchase-totals">
              {settlement.members.map((id, i) => (
                <div key={id}>
                  <dt className="wrap-anywhere">{names[i]}</dt>
                  <dd>
                    <MoneyValue
                      cents={incomeBasis.weights[incomeBasis.members.indexOf(id)] ?? null}
                    />
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>
        <section className="stack">
          <h3>Exceções do fechamento</h3>
          {exceptions.length === 0 ? (
            <p>Nenhuma exceção registrada.</p>
          ) : (
            <ul className="purchase-list">
              {exceptions.map((check) => (
                <li key={check.kind} className="stack">
                  <p className="font-semibold">{closureCheckLabels[check.kind]}</p>
                  <p>
                    {check.count} {check.count === 1 ? 'pendência' : 'pendências'}
                    {check.cents !== null && (
                      <>
                        {' '}
                        · <MoneyValue cents={check.cents} />
                      </>
                    )}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </ContentPanel>
  );
}

export function ClosureHistory({
  history,
  legacy,
  shell,
}: {
  history: PeriodClosure['history'];
  legacy: boolean;
  shell: string;
}) {
  const link = (eventId: string) => {
    const query = new URLSearchParams(shell);
    query.set('voltar', `/app/acerto/fechamento?${shell}`);
    return `/app/configuracoes/historico/${eventId}?${query}`;
  };
  return (
    <ContentPanel title="Histórico de fechamento">
      {history.length === 0 ? (
        <p>
          {legacy
            ? 'Histórico detalhado indisponível para este fechamento.'
            : 'Nenhuma decisão registrada.'}
        </p>
      ) : (
        <ol className="purchase-list">
          {history.map(({ version, action, at, eventId }) => (
            <li key={eventId} className="stack">
              <p>
                Versão {version} · {action === 'CLOSE' ? 'Fechamento' : 'Reabertura'} ·{' '}
                <time dateTime={at}>{moment.format(new Date(at))}</time>
              </p>
              <PrivateLink className="action-link" href={link(eventId)}>
                {action === 'CLOSE' ? 'Ver fechamento' : 'Ver reabertura'}
              </PrivateLink>
            </li>
          ))}
        </ol>
      )}
    </ContentPanel>
  );
}
