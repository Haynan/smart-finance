import { MoneyValue } from '@/components/financial-fields';
import type { PurchaseFunding, PurchaseFundingPreview } from '@/domain/purchase-funding';

export const fundingBlockedLabels = {
  PERIOD_CLOSED: 'A competência está fechada. Consulte o histórico da origem.',
  PAYMENT_HISTORY: 'Há pagamento ativo. A base de acerto desse pagamento está preservada.',
  PROJECTED_RESPONSIBILITY: 'Confirme a responsabilidade da compra para vincular um empréstimo.',
  PURCHASE_REVISION: 'A compra está em revisão. Atualize a classificação para alterar a origem.',
};
const statuses = {
  PENDING: 'Origem pendente de revisão.',
  LINKED: 'Origem financiada vinculada.',
  OWN_FUNDS: 'Recursos próprios confirmados.',
  NOT_REQUIRED: 'Origem sem revisão pendente.',
};

export function FundingStatus({ status }: { status: PurchaseFunding['originStatus'] }) {
  return <p role={status === 'PENDING' ? 'status' : undefined}>{statuses[status]}</p>;
}

export function FundingAmounts({ funding }: { funding: PurchaseFunding }) {
  return (
    <dl className="summary-grid">
      <div>
        <dt>Total da compra</dt>
        <dd>
          <MoneyValue cents={funding.totalCents} />
        </dd>
      </div>
      <div>
        <dt>Valor financiado</dt>
        <dd>
          <MoneyValue cents={funding.fundedCents} />
        </dd>
      </div>
      <div>
        <dt>Base de acerto com recursos próprios</dt>
        <dd>
          <MoneyValue cents={funding.ownCents} />
        </dd>
      </div>
    </dl>
  );
}

export function FundingLinks({ funding }: { funding: PurchaseFunding }) {
  if (!funding.links.length) return null;
  return (
    <ul className="stack" aria-label="Vínculos de financiamento">
      {funding.links.map((link) => (
        <li key={link.componentId} className="stack border-t pt-2">
          <strong className="wrap-anywhere">
            {funding.components.find(({ id }) => id === link.componentId)?.description}
          </strong>
          <p className="wrap-anywhere">
            {link.loanDescription} · <MoneyValue cents={link.cents} />
          </p>
        </li>
      ))}
    </ul>
  );
}

export function PurchaseFundingImpact({
  preview,
  names,
}: {
  preview: PurchaseFundingPreview;
  names: [string, string];
}) {
  const { payload, before, after } = preview;
  const effectiveLink =
    payload.action === 'LINK'
      ? after.links.find(({ componentId }) => componentId === payload.componentId)
      : undefined;
  return (
    <div className="stack wrap-anywhere">
      <FundingStatus status={after.originStatus} />
      <p>
        Base de acerto anterior <MoneyValue cents={before.ownCents} />
      </p>
      <FundingAmounts funding={after} />
      <FundingLinks funding={after} />
      {effectiveLink && (
        <section className="stack">
          <h3>Responsabilidade da parte financiada</h3>
          <dl className="summary-grid">
            {names.map((name, index) => (
              <div key={after.members[index]}>
                <dt>{name}</dt>
                <dd>
                  Na compra <MoneyValue cents={effectiveLink.purchaseShares[index]} />
                </dd>
                <dd>
                  No empréstimo <MoneyValue cents={effectiveLink.loanShares[index]} />
                </dd>
              </div>
            ))}
          </dl>
          {preview.shareDifference && <p>O rateio da compra diverge do rateio do empréstimo.</p>}
        </section>
      )}
      {after.fundedCents !== '0' && (
        <p>A parte financiada entra no acerto na devolução do empréstimo.</p>
      )}
    </div>
  );
}
