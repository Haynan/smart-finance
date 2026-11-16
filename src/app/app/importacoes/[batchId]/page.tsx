import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { FormPanel } from '@/components/form-panel';
import { z } from 'zod';
import { notFound, redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { importBatchReadSchema, importRowReadSchema } from '@/domain/imports';
import { shellQuery } from '@/domain/navigation';
import { formatCivil } from '@/domain/dates/civil';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink as Link } from '@/components/private-link';
import { UndoImportForm } from '../undo-import-form';

export default async function FileImportSummary({
  params,
  searchParams,
}: {
  params: Promise<{ batchId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { batchId } = await params;
  if (!z.uuid().safeParse(batchId).success) notFound();
  const search = await searchParams;
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const shell = shellQuery(search);
  const href = (value: number) => `/app/importacoes/${batchId}?${shell}&pagina=${value}`;
  const [batch, rows, catalog] = await Promise.all([
    client
      .from('import_batches_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .eq('id', batchId)
      .maybeSingle(),
    client
      .from('import_rows_read')
      .select('*', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .eq('batch_id', batchId)
      .order('ordinal')
      .order('id')
      .range((page - 1) * 20, page * 20 - 1),
    readManualCatalog(client, membership.household_id),
  ]);
  if (!batch.error && !batch.data) notFound();
  const parsed = importBatchReadSchema.safeParse(batch.data);
  const entries = z.array(importRowReadSchema).safeParse(rows.data);
  if (
    batch.error ||
    !parsed.success ||
    rows.error ||
    rows.count === null ||
    !entries.success ||
    !catalog
  )
    return <CollectionState state="error" />;
  const current = parsed.data;
  const last = Math.max(1, Math.ceil(rows.count / 20));
  if (page > last) redirect(href(last));
  return (
    <section className="section-group stack">
      <PageHeader title="Resumo da importação" />
      <p>
        {catalog.accounts.find((account) => account.id === current.account_id)?.name ??
          'Conta indisponível'}{' '}
        · arquivo {current.format} ·{' '}
        {{ APPLYING: 'Em andamento', COMPLETE: 'Concluída', UNDONE: 'Desfeita' }[current.state]}.
      </p>
      <p>
        {Math.min(current.next_ordinal - 1, current.total_rows)} de {current.total_rows} registros
        processados. {current.inserted} novos, {current.unchanged} já conhecidos, {current.review}{' '}
        em revisão e {current.candidates} possíveis coincidências.
      </p>
      <p>
        A importação não confirma pagamentos nem altera o saldo informado. Registros anteriores e
        classificações próprias foram preservados.
      </p>
      {current.source_account_reference && (
        <p className="[overflow-wrap:anywhere]">
          Conta informada no arquivo: {current.source_account_reference} · moeda {current.currency}.
        </p>
      )}
      {current.state === 'APPLYING' && (
        <Link
          className="action-link icon-action"
          href={`/app/importacoes/nova?${shell}&retomar=${batchId}`}
          aria-label="Continuar com o mesmo arquivo"
          title="Continuar com o mesmo arquivo"
        >
          <Icon name="arrow-right" />
        </Link>
      )}
      <FormPanel title="Gerenciar importação">
        <UndoImportForm batchId={batchId} state={current.state} />
      </FormPanel>
      <h3>Registros do arquivo</h3>
      <Link
        className="action-link"
        href={`/app/lancamentos/duplicados?${shell}&conta=${current.account_id}`}
      >
        Revisar possíveis duplicados desta conta
      </Link>
      {entries.data.length === 0 ? (
        <CollectionState state="empty" />
      ) : (
        <ol className="purchase-list" start={(page - 1) * 20 + 1}>
          {entries.data.map((entry) => (
            <li key={entry.id} data-testid={`file-row-${entry.ordinal}`}>
              <h4>{entry.data.description}</h4>
              <p className="financial-value">
                <MoneyValue cents={entry.canonical.cents} />
              </p>
              <p>
                Origem física preservada · versão {entry.origin_version}
                {entry.origin_transaction_id !== entry.canonical_id
                  ? ' · Associada a outra identidade ativa'
                  : ''}
              </p>
              <Link
                className="action-link icon-action"
                href={`/app/lancamentos/${entry.origin_transaction_id}?${shell}`}
                aria-label="Ver origem física"
                title="Ver origem física"
              >
                <Icon name="eye" />
              </Link>
              {entry.canonical_id !== entry.origin_transaction_id && (
                <Link
                  className="action-link icon-action"
                  href={`/app/lancamentos/${entry.canonical_id}?${shell}`}
                  aria-label="Ver identidade ativa"
                  title="Ver identidade ativa"
                >
                  <Icon name="eye" />
                </Link>
              )}
              {entry.data.description !== entry.canonical.description && (
                <p>Descrição da identidade ativa: {entry.canonical.description}</p>
              )}
              <p>
                Registro {entry.ordinal} · Data da identidade ativa{' '}
                {formatCivil(entry.canonical.civilDate)} ·{' '}
                {entry.canonical.direction === 'OUT' ? 'Saída' : 'Entrada'} ·{' '}
                {
                  {
                    INSERTED: 'Novo registro',
                    UNCHANGED: 'Registro já conhecido',
                    REVIEW: 'Alteração da origem em revisão',
                  }[entry.outcome]
                }
                .
              </p>

              {entry.canonical.cents === null && (
                <p>Valor em reais pendente; sem conversão automática.</p>
              )}
              {entry.import_undone_at && (
                <p>Importação desfeita; este histórico permanece guardado.</p>
              )}
              <details className="disclosure">
                <summary>Dados de origem do registro {entry.ordinal}</summary>
                <p>Descrição no arquivo: {entry.data.description}.</p>
                <p className="[overflow-wrap:anywhere]">
                  Data original: {entry.data.sourceDateRaw}.{' '}
                  {entry.data.dateSemantic === 'INSTANT'
                    ? 'Horário convertido para Fortaleza.'
                    : 'Data civil preservada.'}
                </p>
                <p>
                  Valor original:{' '}
                  <MoneyValue
                    cents={entry.data.originalCents}
                    currency={entry.data.originalCurrency}
                  />
                  .
                </p>
                {entry.external_id && (
                  <p className="[overflow-wrap:anywhere]">FITID: {entry.external_id}.</p>
                )}
              </details>
            </li>
          ))}
        </ol>
      )}
      <nav aria-label="Paginação dos registros importados" className="flex flex-wrap gap-4">
        <p>
          Página {page} de {last} · {rows.count} registros.
        </p>
        {page > 1 && (
          <Link className="action-link" href={href(page - 1)}>
            Página anterior
          </Link>
        )}
        {page < last && (
          <Link className="action-link" href={href(page + 1)}>
            Próxima página
          </Link>
        )}
      </nav>
      <Link
        className="action-link icon-action"
        href={`/app/importacoes?${shell}`}
        aria-label="Voltar às importações"
        title="Voltar às importações"
      >
        <Icon name="arrow-left" />
      </Link>
    </section>
  );
}
