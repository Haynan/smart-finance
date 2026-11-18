import { useId } from 'react';
import { MoneyValue } from '@/components/financial-fields';
import type { BankReconciliationReversalPreview } from '@/domain/bank-reconciliation-reversal';
import { formatCivil } from '@/domain/dates/civil';

export function SourceNotices({ needsReview, closed }: { needsReview: boolean; closed: boolean }) {
  return (
    <>
      {needsReview && <p>Movimento em revisão após alteração do provedor.</p>}
      {closed && (
        <p>Competência anterior fechada. O ajuste será registrado em uma competência aberta.</p>
      )}
    </>
  );
}

export function BankReconciliationReversalImpact({
  preview,
  names,
}: {
  preview: BankReconciliationReversalPreview;
  names: [string, string];
}) {
  const creditsTitle = useId();
  const returned = (
    BigInt(preview.pendingAfterCents) - BigInt(preview.pendingBeforeCents)
  ).toString();
  return (
    <div className="stack wrap-anywhere">
      <p className="font-semibold">
        {preview.resultStatus === 'REVERSED' ? 'Reversão integral' : 'Reversão parcial'}
      </p>
      <SourceNotices
        needsReview={preview.sourceNeedsReview}
        closed={preview.previousPeriodClosed}
      />
      <dl className="summary-grid">
        <div>
          <dt>Data original do pagamento</dt>
          <dd>{formatCivil(preview.paidOn)}</dd>
        </div>
        <div>
          <dt>Data contábil anterior</dt>
          <dd>{formatCivil(preview.previousPostingDate)}</dd>
        </div>
        <div>
          <dt>Data contábil do ajuste</dt>
          <dd>{formatCivil(preview.payload.postingDate)}</dd>
        </div>
        <div>
          <dt>Excedente devolvido ao movimento</dt>
          <dd>
            <MoneyValue cents={returned} />
          </dd>
        </div>
        <div>
          <dt>Excedente após reversão</dt>
          <dd>
            <MoneyValue cents={preview.pendingAfterCents} />
          </dd>
        </div>
      </dl>
      <ul className="grid gap-3" aria-label="Efeito nas alocações">
        {preview.allocations.map((row) => (
          <li className="stack border-t pt-3" key={row.obligationId}>
            <h3>{row.description}</h3>
            {row.reportAction === 'RELEASED' && <p>Informe liberado</p>}
            {row.reportAction === 'RETAINED' && <p>Informe mantido</p>}
            <dl className="summary-grid">
              <div>
                <dt>Valor desfeito</dt>
                <dd>
                  <MoneyValue cents={row.unappliedCents} />
                </dd>
              </div>
              <div>
                <dt>Valor que permanece alocado</dt>
                <dd>
                  <MoneyValue cents={row.appliedAfterCents} />
                </dd>
              </div>
              <div>
                <dt>Saldo após reversão</dt>
                <dd>
                  <MoneyValue cents={row.remainingCents} />
                </dd>
              </div>
            </dl>
          </li>
        ))}
      </ul>
      <section className="stack" aria-labelledby={creditsTitle}>
        <h3 id={creditsTitle}>Efeito no acerto</h3>
        <dl className="summary-grid">
          {names.map((name, index) => (
            <div key={preview.members[index]}>
              <dt>{name}</dt>
              <dd>
                Crédito anterior <MoneyValue cents={preview.creditsBefore[index]} />
              </dd>
              <dd>
                Crédito após reversão <MoneyValue cents={preview.creditsAfter[index]} />
              </dd>
              <dd>
                Variação no crédito <MoneyValue cents={preview.creditsDelta[index]} />
              </dd>
            </div>
          ))}
        </dl>
      </section>
      <p>O movimento original e os comprovantes ficam no histórico.</p>
    </div>
  );
}
