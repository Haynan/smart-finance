import { MoneyValue } from '@/components/financial-fields';
import { formatCivil } from '@/domain/dates/civil';
import type {
  BankReconciliationPayload,
  BankReconciliationPreview,
} from '@/domain/bank-reconciliation';

export type AllocationMembers = readonly [
  { id: string; name: string },
  { id: string; name: string },
];

export function AllocationSummary({
  preview,
  members,
  requestedAllocations,
}: {
  preview: BankReconciliationPreview;
  members: AllocationMembers;
  requestedAllocations: BankReconciliationPayload['allocations'];
}) {
  const names = preview.members.map(
    (id, index) => members.find((member) => member.id === id)?.name ?? `Integrante ${index + 1}`,
  );
  const funding = preview.funding;
  return (
    <div className="stack wrap-anywhere">
      <dl className="summary-grid">
        {preview.accountType === 'CASH' && (
          <div>
            <dt>Meio de pagamento</dt>
            <dd>Pagamento em espécie</dd>
          </div>
        )}
        <div>
          <dt>Valor do movimento</dt>
          <dd>
            <MoneyValue cents={preview.amountCents} />
          </dd>
        </div>
        <div>
          <dt>Data do pagamento</dt>
          <dd>{formatCivil(preview.paidOn)}</dd>
        </div>
        {preview.postingDate && preview.postingDate !== preview.paidOn && (
          <div>
            <dt>Data contábil da aplicação</dt>
            <dd>{formatCivil(preview.postingDate)}</dd>
          </div>
        )}
        <div>
          <dt>Excedente sem alocação</dt>
          <dd>
            <MoneyValue cents={preview.pendingCents} />
          </dd>
        </div>
      </dl>
      {preview.confirmCash && <p>O movimento em espécie será confirmado.</p>}
      {preview.paymentVersion > 0 && (
        <p>A prévia reúne as alocações já registradas e os novos valores aplicados.</p>
      )}
      <ul className="grid gap-3" aria-label="Alocações conferidas">
        {preview.allocations.map((row) => {
          const requested = requestedAllocations.find(
            ({ obligationId }) => obligationId === row.obligationId,
          );
          const borrowed = funding?.allocations?.find(
            ({ obligationId }) => obligationId === row.obligationId,
          )?.shares;
          return (
            <li key={row.obligationId} className="grid gap-2 border-t pt-3">
              <h3>{row.description}</h3>
              {!requested && <p>Alocação mantida</p>}
              <dl className="summary-grid">
                {requested && (
                  <div>
                    <dt>Saldo anterior</dt>
                    <dd>
                      <MoneyValue
                        cents={(BigInt(row.openAfterCents) + BigInt(requested.cents)).toString()}
                      />
                    </dd>
                  </div>
                )}
                <div>
                  <dt>Valor aplicado</dt>
                  <dd>
                    <MoneyValue cents={requested?.cents ?? row.cents} />
                  </dd>
                </div>
                {requested && (
                  <div>
                    <dt>Saldo restante</dt>
                    <dd>
                      <MoneyValue cents={row.openAfterCents} />
                    </dd>
                  </div>
                )}
                {row.financed.map((cents, index) => (
                  <div key={preview.members[index]}>
                    <dt>
                      {funding?.allocations
                        ? 'Responsabilidade com recursos próprios de '
                        : 'Responsabilidade financiada de '}
                      {names[index]}
                    </dt>
                    <dd>
                      <MoneyValue
                        cents={(BigInt(cents) - BigInt(borrowed?.[index] ?? '0')).toString()}
                      />
                    </dd>
                  </div>
                ))}
              </dl>
              {row.report && (
                <p>
                  <strong>Informe associado</strong> · {formatCivil(row.report.paidOn)} ·{' '}
                  <MoneyValue cents={row.report.cents} />
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <section className="stack">
        <h3>Efeito no acerto</h3>
        <dl className="summary-grid">
          {preview.members.map((memberId, index) => (
            <div key={memberId}>
              <dt>{names[index]}</dt>
              <dd>
                {funding ? 'Contribuição no movimento' : 'Contribuição'}{' '}
                <MoneyValue cents={preview.contributions[index]} />
              </dd>
              {funding && (
                <>
                  <dd>
                    Contribuição própria aplicada{' '}
                    <MoneyValue
                      cents={(
                        BigInt(preview.contributions[index]) -
                        BigInt(preview.pendingContributions[index]) -
                        BigInt(funding.contributions[index])
                      ).toString()}
                    />
                  </dd>
                  <dd>
                    Parte financiada usada <MoneyValue cents={funding.contributions[index]} />
                  </dd>
                  {!funding.allocations && (
                    <dd>
                      Responsabilidade com recursos próprios{' '}
                      <MoneyValue
                        cents={preview.allocations
                          .reduce(
                            (total, row) => total + BigInt(row.financed[index]),
                            -BigInt(funding.responsibility[index]),
                          )
                          .toString()}
                      />
                    </dd>
                  )}
                </>
              )}
              {preview.pendingContributions[index] !== '0' && (
                <dd>
                  Contribuição sem destino{' '}
                  <MoneyValue cents={preview.pendingContributions[index]} />
                </dd>
              )}
              <dd>
                Crédito <MoneyValue cents={preview.credits[index]} />
              </dd>
            </div>
          ))}
        </dl>
        <p>Crédito positivo indica valor a receber. Crédito negativo indica valor a reembolsar.</p>
      </section>
    </div>
  );
}
