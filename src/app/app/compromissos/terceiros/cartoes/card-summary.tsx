import { useId, type ReactNode } from 'react';
import { MoneyValue } from '@/components/financial-fields';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type { ThirdPartyCardPreview } from '@/domain/third-party-card';

export const thirdPartyCardRoute = '/app/compromissos/terceiros/cartoes';
export const schedules = {
  acquisition: {
    title: 'Calendário da compra',
    amount: 'Total da compra',
    installments: 'Parcelas da compra',
  },
  repayment: {
    title: 'Calendário do reembolso',
    amount: 'Total do reembolso',
    installments: 'Parcelas do reembolso',
  },
};

export function CardTerms({
  preview,
  creditorName,
  categoryName,
}: {
  preview: ThirdPartyCardPreview;
  creditorName: string;
  categoryName: string;
}) {
  return (
    <div className="stack min-w-0 wrap-anywhere">
      <h3>{preview.payload.description}</h3>
      <dl className="summary-grid">
        <div>
          <dt>Titular do cartão</dt>
          <dd>{creditorName}</dd>
        </div>
        <div>
          <dt>Categoria de consumo</dt>
          <dd>{categoryName}</dd>
        </div>
        <div>
          <dt>Data da compra</dt>
          <dd>{formatCivil(preview.payload.acquiredOn)}</dd>
        </div>
        <div>
          <dt>Encargos do reembolso</dt>
          <dd>
            <MoneyValue cents={preview.payload.chargesCents} />
          </dd>
        </div>
      </dl>
      {preview.incomeBasis && (
        <p>
          Responsabilidade pelas rendas confirmadas de{' '}
          {formatPeriod(preview.incomeBasis.sourcePeriod.slice(0, 7))}.
        </p>
      )}
    </div>
  );
}

export function CardSchedule({
  kind,
  plan,
  names,
  children,
}: {
  kind: keyof typeof schedules;
  plan: ThirdPartyCardPreview['acquisition'];
  names: [string, string];
  children?: ReactNode;
}) {
  const title = useId();
  const labels = schedules[kind];
  const count = plan.installments.length;
  function row(item: (typeof plan.installments)[number]) {
    return (
      <li key={item.sequence} className="stack border-t pt-2">
        <strong>
          Parcela {item.sequence} de {count}
        </strong>
        <p>
          Competência {formatPeriod(item.period.slice(0, 7))} · Vencimento{' '}
          {formatCivil(item.dueDate)}
        </p>
        <MoneyValue cents={item.cents} />
        <dl className="summary-grid">
          {item.shares.map((amount, index) => (
            <div key={index}>
              <dt>{names[index]}</dt>
              <dd>
                <MoneyValue cents={amount} />
              </dd>
            </div>
          ))}
          {kind === 'repayment' && item.chargeCents !== '0' && (
            <div>
              <dt>Encargo incluído</dt>
              <dd>
                <MoneyValue cents={item.chargeCents} />
              </dd>
            </div>
          )}
        </dl>
      </li>
    );
  }
  return (
    <section className="stack min-w-0 border-t pt-3 wrap-anywhere" aria-labelledby={title}>
      <h3 id={title}>{labels.title}</h3>
      <p>{kind === 'acquisition' ? 'Consumo por competência' : 'Saídas de caixa previstas'}</p>
      <dl className="summary-grid">
        <div>
          <dt>{labels.amount}</dt>
          <dd>
            <MoneyValue cents={plan.totalCents} />
          </dd>
        </div>
        <div>
          <dt>Primeiro vencimento</dt>
          <dd>{formatCivil(plan.firstDueDate)}</dd>
        </div>
        <div>
          <dt>Último vencimento</dt>
          <dd>{formatCivil(plan.lastDueDate)}</dd>
        </div>
        {plan.shares.map((amount, index) => (
          <div key={index}>
            <dt>Responsabilidade total de {names[index]}</dt>
            <dd>
              <MoneyValue cents={amount} />
            </dd>
          </div>
        ))}
      </dl>
      {children ?? (
        <>
          <ol className="grid gap-3" aria-label={labels.installments}>
            {plan.installments.slice(0, 6).map(row)}
          </ol>
          {count > 6 && (
            <details className="disclosure">
              <summary>Demais parcelas ({count - 6})</summary>
              <ol className="grid gap-3" start={7}>
                {plan.installments.slice(6).map(row)}
              </ol>
            </details>
          )}
        </>
      )}
    </section>
  );
}
