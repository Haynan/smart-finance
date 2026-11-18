import { MoneyValue } from '@/components/financial-fields';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type { DebtAgreementPreview } from '@/domain/debt-agreement';

export const agreementLabels = {
  RENEGOTIATE: 'Renegociação do saldo',
  FORGIVE: 'Perdão do saldo',
  CANCEL: 'Cancelamento do saldo',
};

export function AgreementRegisteredPayments({ cents }: { cents: string }) {
  return (
    <div>
      <dt>Pagamentos registrados no app</dt>
      <dd>
        <MoneyValue cents={cents} />
      </dd>
    </div>
  );
}

export function DebtAgreementImpact({
  preview,
  names,
}: {
  preview: DebtAgreementPreview;
  names: [string, string];
}) {
  const { payload } = preview;
  return (
    <div className="stack wrap-anywhere">
      <h3>{agreementLabels[payload.action]}</h3>
      <dl className="summary-grid">
        <div>
          <dt>Data do ajuste</dt>
          <dd>{formatCivil(payload.adjustmentDate)}</dd>
        </div>
        <AgreementRegisteredPayments cents={preview.paidCents} />
        <div>
          <dt>Saldo anterior</dt>
          <dd>
            <MoneyValue cents={preview.previousOpenCents} />
          </dd>
        </div>
        <div>
          <dt>Novo saldo</dt>
          <dd>
            <MoneyValue cents={preview.nextOpenCents} />
          </dd>
        </div>
        {payload.action === 'RENEGOTIATE' ? (
          <>
            <div>
              <dt>Acréscimo do acordo</dt>
              <dd>
                <MoneyValue cents={payload.chargesCents} />
              </dd>
            </div>
            <div>
              <dt>Desconto do acordo</dt>
              <dd>
                <MoneyValue cents={payload.discountCents} />
              </dd>
            </div>
            <div>
              <dt>Último vencimento do novo acordo</dt>
              <dd>{formatCivil(preview.installments.at(-1)!.dueDate)}</dd>
            </div>
          </>
        ) : (
          <div>
            <dt>Valor retirado do saldo</dt>
            <dd>
              <MoneyValue cents={preview.previousOpenCents} />
            </dd>
          </div>
        )}
      </dl>
      <section className="stack">
        <h3>Responsabilidade pelo saldo</h3>
        <dl className="summary-grid">
          {names.map((name, index) => (
            <div key={preview.members[index]}>
              <dt>{name}</dt>
              <dd>
                Anterior <MoneyValue cents={preview.previousShares[index]} />
              </dd>
              <dd>
                Após o ajuste <MoneyValue cents={preview.nextShares[index]} />
              </dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="stack">
        <h3>
          {payload.action === 'RENEGOTIATE'
            ? 'Parcelas substituídas'
            : 'Parcelas com saldo encerrado'}
        </h3>
        <ImpactList
          label={
            payload.action === 'RENEGOTIATE'
              ? 'Parcelas substituídas'
              : 'Parcelas com saldo encerrado'
          }
          rows={preview.replaced.map((row) => (
            <li className="stack border-t pt-2" key={row.obligationId}>
              <strong>Vencimento {formatCivil(row.dueDate)}</strong>
              <p>
                Saldo retirado <MoneyValue cents={row.openCents} />
              </p>
              {row.paidCents !== '0' && (
                <p>
                  Valor pago preservado <MoneyValue cents={row.paidCents} />
                </p>
              )}
            </li>
          ))}
        />
      </section>
      {preview.installments.length > 0 && (
        <section className="stack">
          <h3>Novo calendário</h3>
          <ImpactList
            label="Novo calendário"
            rows={preview.installments.map((row) => (
              <li className="stack border-t pt-2" key={row.sequence}>
                <strong>
                  Parcela {row.sequence} de {preview.installments.length}
                </strong>
                <p>
                  Competência {formatPeriod(row.period.slice(0, 7))} · Vencimento{' '}
                  {formatCivil(row.dueDate)}
                </p>
                <MoneyValue cents={row.totalCents} />
              </li>
            ))}
          />
        </section>
      )}
      <p>Pagamentos e comprovantes anteriores ficam no histórico.</p>
    </div>
  );
}

function ImpactList({ label, rows }: { label: string; rows: React.ReactNode[] }) {
  return (
    <>
      <ol className="grid gap-3" aria-label={label}>
        {rows.slice(0, 6)}
      </ol>
      {rows.length > 6 && (
        <details className="disclosure">
          <summary>Demais parcelas ({rows.length - 6})</summary>
          <ol className="grid gap-3" start={7}>
            {rows.slice(6)}
          </ol>
        </details>
      )}
    </>
  );
}
