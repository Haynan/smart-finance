import type { PaymentBreakdown, PaymentStatus } from '@/domain/money/payments';
import { MoneyValue } from './financial-fields';
import { PrivateLink } from './private-link';
import { formatCivil } from '@/domain/dates/civil';

export const paymentStatusLabels = {
  PROVISIONAL: 'Provisório',
  CONFIRMED: 'Confirmado',
  REVERSED: 'Revertido',
};
export function PaymentSummary({
  value,
  names,
  status,
  preview = false,
  cardPending,
  bankDifference,
}: {
  value: PaymentBreakdown;
  names: [string, string];
  status: PaymentStatus;
  preview?: boolean;
  cardPending?: [string, string];
  bankDifference?: { paymentId: string; query: string; obligationIds: string[] };
}) {
  const pending = cardPending ?? value.pendingContributions;
  return (
    <div className="purchase-summary surface stack" data-testid="payment-summary">
      <h3>{preview ? 'Efeito proposto do pagamento' : 'Pagamento registrado'}</h3>
      <p>
        {preview ? 'Prévia · ' : ''}
        {paymentStatusLabels[status]}
        {cardPending
          ? ' · Fatura do cartão'
          : (value.reconciliation ?? Boolean(value.pendingContributions))
            ? value.accountType === 'CASH'
              ? ' · Conciliação em espécie'
              : ' · Conciliação bancária'
            : value.accountType === 'CASH'
              ? ' · Espécie, origem manual'
              : ' · Banco informado'}
      </p>
      <dl className="purchase-totals summary-grid">
        <div>
          <dt>Valor do movimento</dt>
          <dd className="financial-value">
            <MoneyValue cents={value.amount} />
          </dd>
        </div>
        <div>
          <dt>Data de caixa</dt>
          <dd>{formatCivil(value.paidOn)}</dd>
        </div>
        <div>
          <dt>
            {status === 'REVERSED' ? 'Data da reversão no acerto' : 'Data do lançamento no acerto'}
          </dt>
          <dd>{formatCivil(value.date)}</dd>
        </div>
      </dl>
      {pending?.some((cents) => cents !== '0') && (
        <dl className="purchase-totals summary-grid">
          {pending.map((cents, index) => (
            <div key={index}>
              <dt>
                {cardPending ? 'Pendente de acerto' : 'Excedente sem alocação'} · {names[index]}
              </dt>
              <dd>
                <MoneyValue cents={cents} />
              </dd>
            </div>
          ))}
        </dl>
      )}
      <dl className="purchase-totals summary-grid">
        {value.members.map((id, index) => (
          <div key={id}>
            <dt>Contribuição própria de {names[index]}</dt>
            <dd>
              <MoneyValue
                cents={
                  value.funding || status === 'PROVISIONAL'
                    ? (
                        BigInt(value.contributions[index]) -
                        BigInt(pending?.[index] ?? '0') -
                        BigInt(value.funding?.contributions[index] ?? '0')
                      ).toString()
                    : value.contributions[index]
                }
              />
            </dd>
          </div>
        ))}
        {value.funding && (
          <div>
            <dt>Pago com empréstimo</dt>
            <dd>
              <MoneyValue
                cents={value.funding.contributions
                  .reduce((sum, cents) => sum + BigInt(cents), 0n)
                  .toString()}
              />
            </dd>
          </div>
        )}
      </dl>
      <dl className="purchase-totals summary-grid">
        {value.credits.map((cents, index) => (
          <div key={index}>
            <dt>
              {status === 'PROVISIONAL'
                ? 'Crédito provisório'
                : status === 'REVERSED'
                  ? 'Crédito original'
                  : 'Crédito'}{' '}
              de {names[index]}
            </dt>
            <dd>
              <MoneyValue cents={cents} />
            </dd>
          </div>
        ))}
      </dl>
      <p>Positivo: a receber. Negativo: a reembolsar. Pagamento não adiciona consumo.</p>
      {status === 'PROVISIONAL' && (
        <p>Projeção: não altera o saldo confirmado e pode mudar com os pagamentos ativos.</p>
      )}
      {status === 'REVERSED' && (
        <p>Créditos originais anulados. Movimento de caixa e histórico preservados.</p>
      )}{' '}
      <h4>
        {status === 'PROVISIONAL'
          ? 'Responsabilidade projetada neste pagamento'
          : 'Responsabilidade financiada neste pagamento'}
      </h4>
      <ul className="purchase-components">
        {value.allocations.map((item, index) => (
          <li key={`${item.obligationId}-${index}`}>
            <h4>{item.description}</h4>
            <MoneyValue cents={item.cents} />
            <dl className="purchase-totals summary-grid">
              {item.financed.map((cents, index) => (
                <div key={index}>
                  <dt>{names[index]}</dt>
                  <dd>
                    <MoneyValue cents={cents} />
                  </dd>
                </div>
              ))}
            </dl>
            {bankDifference?.obligationIds.includes(item.obligationId) && (
              <PrivateLink
                className="action-link"
                aria-label={`Explicar diferença em ${item.description}`}
                href={`/app/conciliacao/${item.obligationId}/diferenca/${bankDifference.paymentId}?${bankDifference.query}`}
              >
                Explicar diferença
              </PrivateLink>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
