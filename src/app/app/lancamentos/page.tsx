import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { manualTransaction } from '@/server/manual-transaction';
import { incomePeriod } from '@/domain/money/income';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { shellQuery } from '@/domain/navigation';
import { MoneyValue } from '@/components/financial-fields';
import { CollectionState } from '@/components/collection-state';
import { economicLabels } from '@/components/manual-summary';

export default async function Transactions({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const today = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    timeZone: 'America/Fortaleza',
  }).format(new Date());
  const raw = typeof search.periodo === 'string' ? search.periodo : today;
  const period = incomePeriod.safeParse(`${raw}-01`);
  if (!period.success)
    return (
      <section>
        <h2>Lançamentos por data de caixa</h2>
        <p role="alert">Período inválido. Use MM/aaaa.</p>
      </section>
    );
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const shell = shellQuery({ ...search, periodo: raw });
  const href = (value: number) => `/app/lancamentos?${shell}&pagina=${value}`;
  const records = await client
    .from('transactions_read')
    .select('*', { count: 'exact' })
    .eq('household_id', membership.household_id)
    .eq('source', 'MANUAL')
    .eq('period', period.data)
    .order('civil_date')
    .order('id')
    .range((page - 1) * 20, page * 20 - 1);
  const last = Math.max(1, Math.ceil((records.count ?? 0) / 20));
  if (!records.error && records.count !== null && page > last) redirect(href(last));
  const rows = records.data?.map((row) => manualTransaction(row));
  return (
    <section>
      <h2>Lançamentos por data de caixa</h2>
      <p>
        {formatPeriod(raw)} · Data do movimento não substitui competência do consumo. Relatos
        pendentes não entram no caixa confirmado.
      </p>
      <Link className="action-link" href={`/app/lancamentos/novo?${shell}`}>
        Novo lançamento manual
      </Link>
      <Link className="action-link" href={`/app/contas?${shell}`}>
        Contas e categorias
      </Link>
      <Link className="action-link" href={`/app/configuracoes/conexoes?${shell}`}>
        Histórico das conexões
      </Link>
      <Link className="action-link" href={`/app/importacoes?${shell}`}>
        Importar extrato sintético
      </Link>
      {records.error || records.count === null || !rows || rows.some((row) => !row.success) ? (
        <CollectionState state="error" />
      ) : !rows.length ? (
        <CollectionState state="empty" />
      ) : (
        <>
          <ul className="purchase-list">
            {rows.map(
              (row) =>
                row.success && (
                  <li key={row.data.id}>
                    <h3>{row.data.description}</h3>
                    <p>
                      {formatCivil(row.data.date)} ·{' '}
                      {row.data.direction === 'OUT' ? 'Saída' : 'Entrada'} ·{' '}
                      {economicLabels[row.data.economicType]}
                    </p>
                    <MoneyValue cents={row.data.cents} />
                    <p>
                      {row.data.status === 'PENDING' ? 'Pendente de confirmação' : 'Confirmado'}
                    </p>
                    <Link
                      className="action-link"
                      href={`/app/lancamentos/${row.data.id}?${shell}&pagina=${page}`}
                    >
                      Ver movimento<span className="sr-only">: {row.data.description}</span>
                    </Link>
                  </li>
                ),
            )}
          </ul>
          <nav aria-label="Paginação dos lançamentos">
            <p>
              Página {page} de {last} · {records.count} registros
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
    </section>
  );
}
