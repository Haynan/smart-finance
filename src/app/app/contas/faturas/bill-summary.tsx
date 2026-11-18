'use client';
import { MoneyValue } from '@/components/financial-fields';
import { formatCivil } from '@/domain/dates/civil';
import type { CardBillSummary, CardBillPreview, CardBillSource } from '@/domain/card-bills';

export const coverageLabels = {
  UNKNOWN: 'Total desconhecido',
  INCOMPLETE: 'Composição incompleta',
  COMPLETE: 'Composição conferida',
};
export function BillTotals({ summary }: { summary: CardBillSummary }) {
  const excess = summary.unexplainedCents !== null && BigInt(summary.unexplainedCents) < 0n;
  return (
    <div className="stack">
      <dl className="summary-grid">
        <div>
          <dt>Total declarado</dt>
          <dd>
            <MoneyValue cents={summary.totalCents} />
          </dd>
        </div>
        <div>
          <dt>Soma conhecida dos itens</dt>
          <dd>
            <MoneyValue cents={summary.knownItemsCents} />
          </dd>
        </div>
        <div>
          <dt>{excess ? 'Excesso dos itens sobre o total' : 'Diferença não explicada'}</dt>
          <dd>
            <MoneyValue
              cents={
                excess ? (-BigInt(summary.unexplainedCents!)).toString() : summary.unexplainedCents
              }
            />
          </dd>
        </div>
      </dl>
      <p>
        {coverageLabels[summary.coverageState]} · {summary.itemCount}{' '}
        {summary.itemCount === 1 ? 'item' : 'itens'}
        {summary.unknownItemCount > 0 ? ` · ${summary.unknownItemCount} sem valor em reais` : ''}
        {summary.pendingReviewCount > 0
          ? ` · ${summary.pendingReviewCount} ${summary.pendingReviewCount === 1 ? 'pendência' : 'pendências'} de revisão`
          : ''}
      </p>
    </div>
  );
}
export function BillSource({ source }: { source: CardBillSource }) {
  return (
    <details className="disclosure">
      <summary>Dados informados pela integração</summary>
      <dl className="summary-grid">
        <div>
          <dt>Referência</dt>
          <dd className="break-all">{source.externalId}</dd>
        </div>
        <div>
          <dt>Total original</dt>
          <dd>
            <MoneyValue cents={source.originalTotalCents} currency={source.originalCurrency} />
          </dd>
        </div>
        <div>
          <dt>Vencimento informado</dt>
          <dd>{source.dueDate ? formatCivil(source.dueDate) : 'Não informado'}</dd>
        </div>
        <div>
          <dt>Fechamento informado</dt>
          <dd>{source.closingDate ? formatCivil(source.closingDate) : 'Não informado'}</dd>
        </div>
      </dl>
      <p>
        Pagamentos relatados:{' '}
        {source.reportedPayments === null
          ? 'cobertura não informada'
          : source.reportedPayments.length}
        . Não confirmam quitação.
      </p>
      <p>Encargos podem repetir compras já importadas. Inclua apenas o que foi conferido.</p>
    </details>
  );
}
export function BillPreview({
  preview,
  reason,
  removalDescriptions,
  previousDates,
}: {
  preview: CardBillPreview;
  reason: string;
  removalDescriptions: Record<string, string>;
  previousDates: { closingDate: string | null; dueDate: string | null };
}) {
  return (
    <div className="stack">
      <p>Motivo: {reason}</p>
      <section>
        <h3>Antes</h3>
        <p>
          Fechamento:{' '}
          {previousDates.closingDate ? formatCivil(previousDates.closingDate) : 'Não informado'} ·
          Vencimento: {previousDates.dueDate ? formatCivil(previousDates.dueDate) : 'Não informado'}
        </p>
        <BillTotals summary={preview.summaryBefore} />
      </section>
      <section>
        <h3>Após a confirmação</h3>
        <p>
          Fechamento: {preview.closingDate ? formatCivil(preview.closingDate) : 'Não informado'} ·
          Vencimento: {preview.dueDate ? formatCivil(preview.dueDate) : 'Não informado'}
        </p>
        <BillTotals summary={preview.summaryAfter} />
      </section>
      {preview.additions.length > 0 && (
        <section>
          <h3>Itens incluídos ({preview.additions.length})</h3>
          <ul className="stack">
            {preview.additions.map((i, index) => (
              <li key={index}>
                {i.description} · <MoneyValue cents={i.cents} />
                {i.cents === null && (
                  <>
                    {' '}
                    · Original: <MoneyValue cents={i.originalCents} currency={i.originalCurrency} />
                  </>
                )}
                {i.needsReview && ' · Revisão da compra pendente'}
              </li>
            ))}
          </ul>
        </section>
      )}
      {preview.removals.length > 0 && (
        <section>
          <h3>Itens desvinculados ({preview.removals.length})</h3>
          <ul>
            {preview.removals.map((i) => (
              <li key={i.id}>
                {i.kind === 'TRANSACTION' && 'description' in i.approvedBasis
                  ? i.approvedBasis.description
                  : removalDescriptions[i.id]}{' '}
                · <MoneyValue cents={i.cents} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {preview.warnings.includes('MANUAL_METADATA') && (
        <p role="status">Os metadados conferidos diferem dos informados pela integração.</p>
      )}
      {preview.warnings.includes('SOURCE_CHANGED') && (
        <p role="status">
          A fonte mudou. Esta confirmação adota a fonte atual e preserva as pendências dos itens.
        </p>
      )}
      <p>
        Agrupar não confirma pagamento nem altera classificação, rateio ou valores das compras.
        Itens fora desta seleção permanecem na fatura.
      </p>
    </div>
  );
}
