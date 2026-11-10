import { z } from 'zod';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { importBatchReadSchema } from '@/domain/imports';
import { shellQuery } from '@/domain/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { CollectionState } from '@/components/collection-state';

export default async function FileImports({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const shell = shellQuery(search);
  const href = (value: number) => `/app/importacoes?${shell}&pagina=${value}`;
  const [catalog, records] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    client
      .from('import_batches_read')
      .select('*', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .order('created_at', { ascending: false })
      .order('id')
      .range((page - 1) * 20, page * 20 - 1),
  ]);
  const batches = z.array(importBatchReadSchema).safeParse(records.data);
  const last = Math.max(1, Math.ceil((records.count ?? 0) / 20));
  if (!records.error && records.count !== null && page > last) redirect(href(last));
  return (
    <section>
      <h2>Extratos importados de arquivos</h2>
      <p>
        Use somente arquivos sintéticos. Importações não confirmam pagamentos nem alteram o saldo
        informado das contas.
      </p>
      <Link className="action-link" href={`/app/importacoes/nova?${shell}`}>
        Nova importação
      </Link>
      {records.error || records.count === null || !batches.success || !catalog ? (
        <CollectionState state="error" />
      ) : batches.data.length === 0 ? (
        <CollectionState state="empty" />
      ) : (
        <>
          <ul className="purchase-list">
            {batches.data.map((batch) => (
              <li key={batch.id} data-testid={`file-import-${batch.id}`}>
                <h3>
                  {catalog.accounts.find((account) => account.id === batch.account_id)?.name ??
                    'Conta indisponível'}{' '}
                  · {batch.format}
                </h3>
                <p>
                  Situação:{' '}
                  {
                    { APPLYING: 'Em andamento', COMPLETE: 'Concluída', UNDONE: 'Desfeita' }[
                      batch.state
                    ]
                  }
                  .
                </p>
                <p>
                  Criada em{' '}
                  <time dateTime={batch.created_at}>
                    {new Intl.DateTimeFormat('pt-BR', {
                      dateStyle: 'short',
                      timeStyle: 'short',
                      timeZone: 'America/Fortaleza',
                    }).format(new Date(batch.created_at))}
                  </time>{' '}
                  (Fortaleza).
                </p>
                <p>
                  {Math.min(batch.next_ordinal - 1, batch.total_rows)} de {batch.total_rows}{' '}
                  registros processados · {batch.inserted} novos, {batch.unchanged} já conhecidos,{' '}
                  {batch.review} em revisão, {batch.candidates} possíveis coincidências.
                </p>
                <Link className="action-link" href={`/app/importacoes/${batch.id}?${shell}`}>
                  Ver resumo da importação
                </Link>
                {batch.state === 'APPLYING' && (
                  <Link
                    className="action-link"
                    href={`/app/importacoes/nova?${shell}&retomar=${batch.id}`}
                  >
                    Continuar com o mesmo arquivo
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <nav aria-label="Paginação das importações" className="flex flex-wrap gap-4">
            <p>
              Página {page} de {last} · {records.count} importações.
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
        </>
      )}
      <Link className="action-link" href={`/app/lancamentos?${shell}`}>
        Voltar aos lançamentos
      </Link>
    </section>
  );
}
