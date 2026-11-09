import Link from 'next/link';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { paymentStatusSchema } from '@/domain/money/payments';
import { incomeSchema } from '@/domain/money/income';
import { civilDate, formatCivil } from '@/domain/dates/civil';
import { shellQuery } from '@/domain/navigation';
import { MoneyValue } from '@/components/financial-fields';
import { CollectionState } from '@/components/collection-state';
import { paymentStatusLabels } from '@/components/payment-summary';

const balancesSchema = z
  .array(
    z.object({
      member_id: z.uuid(),
      confirmed: z.string().regex(/^(0|-?[1-9]\d*)$/),
      provisional: z.string().regex(/^(0|-?[1-9]\d*)$/),
    }),
  )
  .length(2);
const rowsSchema = z.array(
  z.object({
    id: z.uuid(),
    amount: incomeSchema.shape.cents,
    paid_on: civilDate,
    status: paymentStatusSchema,
  }),
);
export default async function Settlement({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const shell = shellQuery(search);
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const href = (number: number) => `/app/acerto?${shell}&pagina=${number}`;
  const [balances, people, payments] = await Promise.all([
    client
      .from('settlement_balances_read')
      .select('member_id,confirmed,provisional')
      .eq('household_id', membership.household_id),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true)
      .order('member_order'),
    client
      .from('payments_read')
      .select('id,amount,paid_on,status', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .order('posting_date', { ascending: false })
      .order('id')
      .range((page - 1) * 20, page * 20 - 1),
  ]);
  const last = Math.max(1, Math.ceil((payments.count ?? 0) / 20));
  if (!payments.error && payments.count !== null && page > last) redirect(href(last));
  const parsedBalances = balancesSchema.safeParse(balances.data),
    rows = rowsSchema.safeParse(payments.data);
  return (
    <section>
      <h2>Acerto do casal</h2>
      <p>
        Saldos e pagamentos acumulados de todos os períodos. Período e perspectiva do topo são
        preservados na navegação.
      </p>
      <p>
        Sem saldo anterior confirmado; estes valores abrangem apenas pagamentos registrados no
        aplicativo.
      </p>
      {balances.error ||
      people.error ||
      !parsedBalances.success ||
      people.data?.length !== 2 ||
      !people.data.every((m) => parsedBalances.data.some((b) => b.member_id === m.id)) ? (
        <CollectionState state="error" />
      ) : (
        <ul className="purchase-list">
          {people.data.map((person) => {
            const balance = parsedBalances.data.find((b) => b.member_id === person.id)!;
            return (
              <li key={person.id} data-testid={`balance-${person.id}`}>
                <h3>{person.profiles.display_name}</h3>
                <dl className="purchase-totals">
                  <div>
                    <dt>Crédito confirmado</dt>
                    <dd>
                      <MoneyValue cents={balance.confirmed} />
                    </dd>
                  </div>
                  <div>
                    <dt>Crédito provisório</dt>
                    <dd>
                      <MoneyValue cents={balance.provisional} />
                    </dd>
                  </div>
                </dl>
                <p>
                  Positivo: a receber. Negativo: a reembolsar. Provisório não altera o confirmado.
                </p>
              </li>
            );
          })}
        </ul>
      )}
      <h3>Pagamentos registrados</h3>
      {payments.error || payments.count === null || !rows.success ? (
        <CollectionState state="error" />
      ) : !rows.data.length ? (
        <CollectionState state="empty" />
      ) : (
        <>
          <ul className="purchase-list">
            {rows.data.map((payment) => (
              <li key={payment.id}>
                <h4>{paymentStatusLabels[payment.status]}</h4>
                <p>Caixa em {formatCivil(payment.paid_on)}</p>
                <MoneyValue cents={payment.amount} />
                <Link
                  className="action-link"
                  href={`/app/acerto/pagamentos/${payment.id}?${shell}&pagina=${page}`}
                >
                  Ver pagamento
                </Link>
              </li>
            ))}
          </ul>
          <nav aria-label="Paginação dos pagamentos">
            <p>
              Página {page} de {last} · {payments.count} registros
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
        Consultar movimentos de caixa
      </Link>
    </section>
  );
}
