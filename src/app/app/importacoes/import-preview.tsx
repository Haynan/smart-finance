'use client';
import type { FileImportPreview } from '@/domain/statement-import';
import { importSourceLabels } from '@/domain/imports';
import { formatCivil } from '@/domain/dates/civil';
import { MoneyValue } from '@/components/financial-fields';
import { Button } from '@/components/ui/button';

export function ImportPreview({
  preview,
  page,
  onPage,
}: {
  preview: FileImportPreview;
  page: number;
  onPage: (page: number) => void;
}) {
  const last = Math.max(1, Math.ceil(preview.rows.length / 20));
  return (
    <section className="section-group stack" aria-label="Prévia do extrato">
      <h3>Confira o extrato antes de importar</h3>
      <p>
        {preview.manifest.format} · {preview.manifest.totalRows} registros · moeda{' '}
        {preview.manifest.currency}.
      </p>
      {preview.manifest.sourceAccountReference && (
        <p className="[overflow-wrap:anywhere]">
          Conta informada no arquivo: {preview.manifest.sourceAccountReference}.
        </p>
      )}
      {preview.manifest.sourceAccountType && (
        <p>
          Tipo informado no arquivo:{' '}
          {preview.manifest.sourceAccountType === 'CREDIT_CARD' ? 'Cartão' : 'Conta bancária'}.
        </p>
      )}
      <p>
        {preview.counts.inserted} novos, {preview.counts.unchanged} já conhecidos,{' '}
        {preview.counts.review} em revisão e {preview.counts.candidates} possíveis coincidências.
      </p>
      <p>
        As coincidências são avisos: todas as linhas legítimas serão preservadas para revisão, sem
        mesclar ou apagar registros anteriores. Duas compras iguais podem ser diferentes.
      </p>
      <ol className="purchase-list" start={(page - 1) * 20 + 1}>
        {preview.rows.slice((page - 1) * 20, page * 20).map((row) => (
          <li key={row.ordinal} data-testid={`preview-row-${row.ordinal}`}>
            <h4>{row.description}</h4>
            <p className="financial-value">
              <MoneyValue cents={row.cents} />
            </p>
            <p>
              Registro {row.ordinal} · {formatCivil(row.civilDate)} ·{' '}
              {row.direction === 'OUT' ? 'Saída' : 'Entrada'}.
            </p>

            {row.cents === null && <p>Valor em reais pendente; sem conversão automática.</p>}
            <details className="disclosure">
              <summary>Dados de origem do registro {row.ordinal}</summary>
              <p>
                Valor original:{' '}
                <MoneyValue cents={row.originalCents} currency={row.originalCurrency} />.
              </p>
              <p className="[overflow-wrap:anywhere]">
                Data original: {row.sourceDateRaw}.{' '}
                {row.dateSemantic === 'INSTANT'
                  ? 'Horário convertido para Fortaleza.'
                  : 'Data civil preservada.'}
              </p>
              {row.externalId && (
                <p className="[overflow-wrap:anywhere]">FITID: {row.externalId}.</p>
              )}
            </details>
            {preview.candidates
              .filter((candidate) => candidate.ordinal === row.ordinal)
              .map((candidate) => (
                <div key={candidate.transactionId}>
                  <p>Possível coincidência com:</p>
                  <p>{candidate.description}</p>
                  <p>
                    {formatCivil(candidate.civilDate)} ·{' '}
                    {candidate.direction === 'OUT' ? 'Saída' : 'Entrada'} ·{' '}
                    {importSourceLabels[candidate.source]}.
                  </p>
                  <MoneyValue cents={candidate.cents} />
                </div>
              ))}
          </li>
        ))}
      </ol>
      <nav aria-label="Paginação da prévia" className="flex flex-wrap gap-4">
        <p>
          Página {page} de {last} · até 20 registros por página.
        </p>
        {page > 1 && (
          <Button type="button" variant="outline" onClick={() => onPage(page - 1)}>
            Página anterior
          </Button>
        )}
        {page < last && (
          <Button type="button" variant="outline" onClick={() => onPage(page + 1)}>
            Próxima página
          </Button>
        )}
      </nav>
    </section>
  );
}
