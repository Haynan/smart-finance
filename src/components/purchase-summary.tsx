import { MoneyValue } from './financial-fields';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type { ObligationApproval } from '@/domain/money/responsibility';

export const responsibilityLabels = {
  PERSONAL_A: 'Pessoal do integrante A',
  PERSONAL_B: 'Pessoal do integrante B',
  INCOME_RATIO: 'Proporcional às rendas',
  HALF: 'Metade para cada integrante',
  CUSTOM_PERCENT: 'Percentuais definidos por nós',
  CUSTOM_AMOUNT: 'Valores definidos por nós',
};
const kinds = { BASE: 'Consumo', FEE: 'Encargo', DISCOUNT: 'Desconto' };
export function PurchaseSummary({
  approval,
  names,
  loan = false,
  thirdPartyAcquisition = false,
}: {
  approval: ObligationApproval;
  names: [string, string];
  loan?: boolean;
  thirdPartyAcquisition?: boolean;
}) {
  return (
    <section className="purchase-summary surface stack" data-testid="purchase-summary">
      <h3>{approval.description}</h3>
      <p>
        Competência {formatPeriod(approval.period.slice(0, 7))}
        {!thirdPartyAcquisition && ` · Vencimento ${formatCivil(approval.dueDate)}`}
      </p>
      {approval.contract && <p>Data da compra {formatCivil(approval.contract.contractDate)}</p>}
      <dl className="purchase-totals summary-grid">
        <div>
          <dt>Total</dt>
          <dd className="financial-value">
            <MoneyValue cents={approval.total} />
          </dd>
        </div>
        {approval.shares.map((value, index) => (
          <div key={approval.members[index]}>
            <dt>{names[index]}</dt>
            <dd>
              <MoneyValue cents={value} />
            </dd>
          </div>
        ))}
      </dl>
      {thirdPartyAcquisition ? (
        <p>Compra financiada no cartão de terceiro.</p>
      ) : (
        !loan && <p>Compra não confirma pagamento.</p>
      )}
      {approval.incomeBasis && (
        <p>
          {approval.contract
            ? 'Rendas confirmadas da contratação'
            : approval.incomeBasis.status === 'projection'
              ? 'Projeção de rendas: exige revisão antes do fechamento'
              : 'Rendas confirmadas'}{' '}
          · Origem {formatPeriod(approval.incomeBasis.sourcePeriod.slice(0, 7))}.
        </p>
      )}
      <ul className="purchase-components">
        {approval.components.map((component, index) => (
          <li key={index}>
            <h4>{component.description}</h4>
            <p>
              {loan && component.kind === 'BASE' ? 'Base do financiamento' : kinds[component.kind]}{' '}
              · <MoneyValue cents={component.signedCents} /> ·{' '}
              {responsibilityLabels[component.policy.mode]}
            </p>
            <p>
              {names[0]}: <MoneyValue cents={component.shares[0]} /> · {names[1]}:{' '}
              <MoneyValue cents={component.shares[1]} />
            </p>
          </li>
        ))}
      </ul>
      <details className="disclosure">
        <summary>Como funciona</summary>
        <p>Alterar renda não recalcula esta responsabilidade automaticamente.</p>
      </details>
    </section>
  );
}
