import { MoneyValue } from '@/components/financial-fields';
import type { CashLoanPreview } from '@/domain/cash-loans';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';

export const cashLoanRoute = '/app/compromissos/terceiros';

export function CashLoanTerms({
  preview,
  names,
  creditorName,
  registered = false,
}: {
  preview: CashLoanPreview;
  names: [string, string];
  creditorName: string;
  registered?: boolean;
}) {
  const { payload, receipt } = preview;
  const opening = payload.receipt.kind === 'OPENING' ? payload.receipt : null;
  return (
    <div className="stack min-w-0 wrap-anywhere">
      <h3>{payload.description}</h3>
      <dl className="summary-grid">
        <div>
          <dt>Credor</dt>
          <dd>{creditorName}</dd>
        </div>
        <div>
          <dt>Data do contrato</dt>
          <dd>{formatCivil(payload.contractDate)}</dd>
        </div>
        <div>
          <dt>Origem</dt>
          <dd>{opening ? 'Saldo anterior' : 'Recebimento novo'}</dd>
        </div>
        {receipt && (
          <>
            <div>
              <dt>Conta de entrada</dt>
              <dd>{receipt.accountName}</dd>
            </div>
            <div>
              <dt>Data do recebimento</dt>
              <dd>{formatCivil(receipt.receivedOn)}</dd>
            </div>
          </>
        )}
        {payload.principalCents !== null && (
          <div>
            <dt>{opening ? 'Principal original' : 'Principal recebido'}</dt>
            <dd>
              <MoneyValue cents={payload.principalCents} />
            </dd>
          </div>
        )}
        {payload.chargesCents !== null && (
          <div>
            <dt>{opening ? 'Encargos originais' : 'Encargos manuais'}</dt>
            <dd>
              <MoneyValue cents={payload.chargesCents} />
            </dd>
          </div>
        )}
        {payload.forgiveness && (
          <div>
            <dt>Desconto ou perdão</dt>
            <dd>
              <MoneyValue cents={payload.forgiveness.cents} /> · {payload.forgiveness.reason}
            </dd>
          </div>
        )}
        {opening && payload.totalToRepayCents !== null && (
          <div>
            <dt>Total original a devolver</dt>
            <dd>
              <MoneyValue cents={payload.totalToRepayCents} />
            </dd>
          </div>
        )}
        <div>
          <dt>{registered ? 'Saldo agendado no cadastro' : 'Saldo a agendar'}</dt>
          <dd>
            <MoneyValue cents={preview.outstandingCents} />
          </dd>
        </div>
        <div>
          <dt>Primeiro vencimento</dt>
          <dd>{formatCivil(preview.firstDueDate)}</dd>
        </div>
        <div>
          <dt>Último vencimento</dt>
          <dd>{formatCivil(preview.lastDueDate)}</dd>
        </div>
        {names.map((name, index) => (
          <div key={preview.approval.members[index]}>
            <dt>{name}</dt>
            <dd>
              <MoneyValue cents={preview.approval.shares[index]} />
            </dd>
          </div>
        ))}
      </dl>
      {preview.approval.incomeBasis && (
        <p>
          Responsabilidade pelas rendas confirmadas de{' '}
          {formatPeriod(preview.approval.incomeBasis.sourcePeriod.slice(0, 7))}.
        </p>
      )}
      {receipt && <p>A entrada do empréstimo não entra no cálculo da renda.</p>}
      {preview.warnings.includes('PAST_DUE') && <p>O primeiro vencimento está no passado.</p>}
      {opening && (
        <section className="stack">
          <h4>Histórico anterior ao sistema</h4>
          <dl className="summary-grid">
            <div>
              <dt>Data de referência do saldo</dt>
              <dd>{formatCivil(opening.asOfDate)}</dd>
            </div>
            <div>
              <dt>Parcelas já pagas</dt>
              <dd>{opening.priorPaidCount ?? 'Não informado'}</dd>
            </div>
            <div>
              <dt>Valor já pago</dt>
              <dd>
                <MoneyValue cents={opening.priorPaidCents} />
              </dd>
            </div>
            {opening.remainingPrincipalCents !== null && (
              <div>
                <dt>Principal remanescente</dt>
                <dd>
                  <MoneyValue cents={opening.remainingPrincipalCents} />
                </dd>
              </div>
            )}
            {opening.remainingChargesCents !== null && (
              <div>
                <dt>Encargos remanescentes</dt>
                <dd>
                  <MoneyValue cents={opening.remainingChargesCents} />
                </dd>
              </div>
            )}
          </dl>
          {preview.composition === 'PENDING' && <p>Composição do saldo a confirmar</p>}
        </section>
      )}
    </div>
  );
}

export function CashLoanSchedule({ preview }: { preview: CashLoanPreview }) {
  const count = preview.installments.length;
  function row(item: CashLoanPreview['installments'][number]) {
    return (
      <li className="stack border-t pt-2" key={item.sequence}>
        <strong>
          Parcela {item.sequence} de {count}
        </strong>
        <p>
          Competência {formatPeriod(item.period.slice(0, 7))} · Vencimento{' '}
          {formatCivil(item.dueDate)}
        </p>
        <MoneyValue cents={item.totalCents} />
      </li>
    );
  }
  return (
    <section className="stack">
      <h3>Parcelas previstas</h3>
      <ol className="grid gap-3" aria-label="Parcelas previstas">
        {preview.installments.slice(0, 6).map(row)}
      </ol>
      {count > 6 && (
        <details className="disclosure">
          <summary>Demais parcelas ({count - 6})</summary>
          <ol className="grid gap-3" start={7}>
            {preview.installments.slice(6).map(row)}
          </ol>
        </details>
      )}
    </section>
  );
}
