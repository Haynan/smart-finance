import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { incomePeriod } from '@/domain/money/income';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import { MoneyValue } from '@/components/financial-fields';
import { CollectionState } from '@/components/collection-state';
import { shellQuery } from '@/domain/navigation';

export default async function Purchases({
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
        <h2>Compras por competência</h2>
        <p role="alert">Competência inválida. Use o campo Período no formato MM/aaaa.</p>
      </section>
    );
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const filters = new URLSearchParams(shellQuery({ ...search, periodo: raw }));
  const href = (number: number) => {
    const query = new URLSearchParams(filters);
    query.set('pagina', String(number));
    return `/app/compromissos?${query}`;
  };
  const records = await client
    .from('obligations_read')
    .select('id,description,due_date,total', { count: 'exact' })
    .eq('household_id', membership.household_id)
    .eq('period', period.data)
    .order('due_date')
    .order('id')
    .range((page - 1) * 20, page * 20 - 1);
  const last = Math.max(1, Math.ceil((records.count ?? 0) / 20));
  if (!records.error && records.count !== null && page > last) redirect(href(last));
  return (
    <section>
      <h2>Compras por competência</h2>
      <p>{formatPeriod(raw)} · Registrar responsabilidade não confirma pagamento.</p>
      <Link className="action-link" href={`/app/compromissos/nova?${filters}`}>
        Nova compra
      </Link>
      {records.error || records.count === null ? (
        <CollectionState state="error" />
      ) : !records.data?.length ? (
        <CollectionState state="empty" />
      ) : (
        <>
          <ul className="purchase-list">
            {records.data.map((record) => (
              <li key={record.id}>
                <h3>{record.description}</h3>
                <p>Vencimento {formatCivil(record.due_date)}</p>
                <MoneyValue cents={record.total} />
                <Link
                  className="action-link"
                  href={`/app/compromissos/${record.id}?${filters}&pagina=${page}`}
                >
                  Ver compra<span className="sr-only">: {record.description}</span>
                </Link>
              </li>
            ))}
          </ul>
          <nav aria-label="Paginação das compras">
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
