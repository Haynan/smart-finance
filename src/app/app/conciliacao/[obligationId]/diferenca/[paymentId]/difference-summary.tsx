import { RevisionPreview } from '@/app/app/compromissos/recorrencias/[id]/revision-preview';
import { MoneyValue } from '@/components/financial-fields';
import type { BankDifference, BankDifferencePreview } from '@/domain/bank-difference';
import { adjustmentLabels } from './difference-draft';

export function DifferenceAmounts({ difference }: { difference: BankDifference }) {
  const adjustments = (
    BigInt(difference.adjustedDueCents) - BigInt(difference.regularCents)
  ).toString();
  const values = [
    ['Previsto originalmente', difference.originalCents],
    ['Valor regular', difference.regularCents],
    ['Ajustes pontuais', adjustments],
    ['Devido ajustado', difference.adjustedDueCents],
    ['Pago alocado', difference.confirmedCents],
    ['Saldo restante', difference.remainingCents],
    ['Diferença entre pago e regular', difference.differenceCents],
    ['Diferença a explicar', difference.unexplainedCents],
    ['Custo evitável', difference.avoidableCents],
    ['Excedente sem alocação', difference.pendingMovementCents],
  ] as const;
  return (
    <dl className="summary-grid">
      {values.map(([label, cents]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>
            <MoneyValue cents={cents} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function DifferencePreview({
  preview,
  names,
}: {
  preview: BankDifferencePreview;
  names: [string, string];
}) {
  const payment = preview.newPayment?.allocations.find(
    ({ obligationId }) => obligationId === preview.after.obligationId,
  );
  const { future } = preview;
  return (
    <div className="stack wrap-anywhere">
      <p>
        {preview.payload.settle
          ? 'Baixa integral'
          : preview.after.status === 'COMPLETE'
            ? 'Explicação concluída'
            : 'A esclarecer'}
      </p>
      <DifferenceAmounts difference={preview.after} />
      {preview.adjustments.length > 0 && (
        <ul aria-label="Ajustes explicados" className="grid gap-3">
          {preview.adjustments.map((adjustment, index) => (
            <li key={index} className="grid gap-1 border-t pt-3">
              <h3>{adjustmentLabels[adjustment.kind]}</h3>
              <MoneyValue cents={adjustment.signedCents} />
              <p>{adjustment.reason}</p>
              {adjustment.avoidable && <p>Incluído no custo evitável</p>}
              <dl className="summary-grid">
                {adjustment.shares.map((amount, member) => (
                  <div key={member}>
                    <dt>{names[member]}</dt>
                    <dd>
                      <MoneyValue cents={amount} />
                    </dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
      {future?.payload.kind === 'AMOUNT' && (
        <section className="stack border-t pt-3">
          <h3>Próximas ocorrências</h3>
          <dl>
            <div>
              <dt>Próximo valor regular</dt>
              <dd>
                <MoneyValue cents={future.payload.cents} />
              </dd>
            </div>
          </dl>
          <RevisionPreview preview={future} names={names} />
        </section>
      )}
      {payment && (
        <section className="stack border-t pt-3">
          <h3>Efeito no pagamento</h3>
          <dl className="summary-grid">
            <div>
              <dt>Excedente aplicado nesta operação</dt>
              <dd>
                <MoneyValue cents={preview.payload.applyPendingCents} />
              </dd>
            </div>
            {payment.financed.map((amount, index) => (
              <div key={index}>
                <dt>Responsabilidade financiada acumulada de {names[index]}</dt>
                <dd>
                  <MoneyValue cents={amount} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      )}
    </div>
  );
}
