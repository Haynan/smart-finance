import type { PaymentBreakdown, PaymentStatus } from '@/domain/money/payments';
import { MoneyValue } from './financial-fields';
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
}: {
  value: PaymentBreakdown;
  names: [string, string];
  status: PaymentStatus;
  preview?: boolean;
}) {
  return (
    <div className="purchase-summary section-group stack" data-testid="payment-summary">
      <h3>{preview ? 'Efeito proposto do pagamento' : 'Pagamento registrado'}</h3>
      <p>
        {preview ? 'Prévia · ' : ''}
        {paymentStatusLabels[status]}
        {value.accountType === 'CASH' ? ' · Espécie, origem manual' : ' · Banco informado'}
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
      <dl className="purchase-totals summary-grid">
        {value.members.map((id, index) => (
          <div key={id}>
            <dt>Contribuição própria de {names[index]}</dt>
            <dd>
              <MoneyValue cents={value.contributions[index]} />
            </dd>
          </div>
        ))}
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
      <p>
        Positivo indica valor a receber; negativo, a reembolsar. O pagamento não adiciona outro
        consumo.
      </p>
      {status === 'PROVISIONAL' && (
        <p>
          Estas projeções não alteram o saldo confirmado e podem mudar conforme os pagamentos
          ativos.
        </p>
      )}
      {status === 'REVERSED' && (
        <p>
          Créditos originais anulados pela reversão. O movimento de caixa e o histórico foram
          preservados.
        </p>
      )}{' '}
      <h4>
        {status === 'PROVISIONAL'
          ? 'Responsabilidade projetada neste pagamento'
          : 'Responsabilidade financiada neste pagamento'}
      </h4>
      <ul className="purchase-components">
        {value.allocations.map((item) => (
          <li key={item.obligationId}>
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
          </li>
        ))}
      </ul>
    </div>
  );
}
