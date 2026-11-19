import { CollectionState } from '@/components/collection-state';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil } from '@/domain/dates/civil';
import type {
  ConfirmedSettlementLine,
  ForecastSettlementLine,
  ProvisionalSettlementLine,
  SettlementBlock,
} from '@/domain/monthly-settlement';
import { SettlementAmount } from './monthly-settlement-summary';

const labels = {
  CONFIRMED: 'Confirmadas',
  FORECAST: 'Previstas',
  PROVISIONAL: 'Provisórias',
} as const;
const forecastStatus = {
  APPROVED: 'Rateio aprovado',
  PROJECTED: 'Rateio projetado',
  UNKNOWN: 'Rateio a confirmar',
} as const;
const forecastBasis = {
  ONE_OFF: 'Despesa avulsa',
  RECURRENCE: 'Recorrência',
  CARD_PURCHASE: 'Compra no cartão',
  CASH_LOAN: 'Devolução de empréstimo',
  THIRD_PARTY_CARD: 'Reembolso a terceiro',
} as const;
const confirmedBasis = {
  PAYMENT_APPLY: 'Pagamento aplicado',
  PAYMENT_REVERSE: 'Pagamento revertido',
  OPENING_APPLY: 'Saldo inicial aceito',
  OPENING_REVERSE: 'Saldo inicial revertido',
  REIMBURSEMENT_APPLY: 'Reembolso confirmado',
  REIMBURSEMENT_REVERSE: 'Reembolso revertido',
} as const;

type Line = ConfirmedSettlementLine | ForecastSettlementLine | ProvisionalSettlementLine;

export function SettlementLineDetails({
  line,
  names,
  compact = false,
}: {
  line: Line;
  names: [string, string];
  compact?: boolean;
}) {
  if ('dueDate' in line) {
    return (
      <>
        <p>
          {forecastBasis[line.kind]} · {forecastStatus[line.status]} · Vence em{' '}
          {formatCivil(line.dueDate)}
        </p>
        <dl className="purchase-totals">
          <SettlementAmount label="Valor em aberto" cents={line.dueCents} />
          <SettlementAmount label={`Cota de ${names[0]}`} cents={line.shares?.[0] ?? null} />
          <SettlementAmount label={`Cota de ${names[1]}`} cents={line.shares?.[1] ?? null} />
        </dl>
      </>
    );
  }
  return (
    <>
      <p>
        {'kind' in line ? confirmedBasis[line.kind] : 'Aguardando confirmação'} · Data contábil{' '}
        {formatCivil(line.postingDate)}
      </p>
      {line.paidOn && line.paidOn !== line.postingDate && (
        <p>Caixa em {formatCivil(line.paidOn)}</p>
      )}
      <div className="summary-grid">
        {names.map((name, i) => (
          <div key={i} className="min-w-0">
            <p className="break-words font-semibold">{name}</p>
            <dl className="purchase-totals">
              {'kind' in line && line.kind.startsWith('PAYMENT_') && !compact && (
                <>
                  <SettlementAmount
                    label="Devido na base financiada"
                    cents={line.responsibility[i]}
                  />
                  <SettlementAmount label="Pago na base financiada" cents={line.paid[i]} />
                  <SettlementAmount
                    label="Pago com recursos próprios"
                    cents={line.contributions[i]}
                  />
                </>
              )}
              {'pendingContributions' in line && (
                <SettlementAmount label="Valor sem alocação" cents={line.pendingContributions[i]} />
              )}
              <SettlementAmount label="Variação no crédito" cents={line.credits[i]} />
            </dl>
          </div>
        ))}
      </div>
    </>
  );
}

function SettlementLineLink({
  line,
  shell,
  paymentQuery,
}: {
  line: Line;
  shell: string;
  paymentQuery: string;
}) {
  let href: string;
  let label: string;
  if ('dueDate' in line) {
    href = line.occurrenceId
      ? `/app/compromissos/calendario/${line.occurrenceId}?${shell}`
      : `/app/compromissos/${line.id}?${shell}`;
    label = line.occurrenceId ? 'Ver ocorrência' : 'Ver obrigação';
  } else if ('kind' in line) {
    href = `/app/acerto/bases/${line.id}?${paymentQuery}`;
    label = 'Ver lançamento';
  } else {
    href = `/app/acerto/pagamentos/${line.id}?${paymentQuery}`;
    label = 'Ver pagamento';
  }
  return (
    <PrivateLink href={href} className="action-link">
      {label}
    </PrivateLink>
  );
}

export function MonthlySettlementLines({
  block,
  data,
  names,
  links,
  shell,
  paymentQuery,
}: {
  block: SettlementBlock;
  data: { page: number; pageSize: number; total: number; rows: Line[] } | null;
  names: [string, string] | null;
  links: { filters: Record<SettlementBlock, string>; previous: string | null; next: string | null };
  shell: string;
  paymentQuery: string;
}) {
  return (
    <div id="bases-do-acerto" className="min-w-0">
      <ContentPanel title="Bases do acerto">
        <div className="stack">
          <nav aria-label="Bases por estado" className="flex flex-wrap gap-2">
            {Object.entries(links.filters).map(([key, href]) => {
              const item = key as SettlementBlock;
              return (
                <Button asChild key={item} variant={item === block ? 'default' : 'outline'}>
                  <PrivateLink href={href} aria-current={item === block ? 'page' : undefined}>
                    {labels[item]}
                  </PrivateLink>
                </Button>
              );
            })}
          </nav>
          {!data || !names ? (
            <CollectionState state="error" />
          ) : !data.rows.length ? (
            <CollectionState state="empty" />
          ) : (
            <ul className="stack" aria-label={labels[block]}>
              {data.rows.map((line) => (
                <li key={line.id} className="stack surface min-w-0">
                  <h3 className="break-words">{line.description}</h3>
                  <SettlementLineDetails line={line} names={names} compact />
                  <SettlementLineLink line={line} shell={shell} paymentQuery={paymentQuery} />
                </li>
              ))}
            </ul>
          )}
          {data && (links.previous || links.next) && (
            <nav className="pagination" aria-label="Paginação · Bases do acerto">
              {links.previous && (
                <Button asChild variant="outline" size="icon" aria-label="Página anterior">
                  <PrivateLink href={links.previous}>
                    <Icon name="arrow-left" />
                  </PrivateLink>
                </Button>
              )}
              <span>
                Página {data.page} de {Math.ceil(data.total / data.pageSize)}
              </span>
              {links.next && (
                <Button asChild variant="outline" size="icon" aria-label="Próxima página">
                  <PrivateLink href={links.next}>
                    <Icon name="arrow-right" />
                  </PrivateLink>
                </Button>
              )}
            </nav>
          )}
        </div>
      </ContentPanel>
    </div>
  );
}
