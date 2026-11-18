import { FormPanel } from '@/components/form-panel';
import { PaymentCollection } from './payment-collection';
import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { paymentStatusSchema } from '@/domain/money/payments';
import { incomeSchema } from '@/domain/money/income';
import { civilDate } from '@/domain/dates/civil';
import { shellQuery } from '@/domain/navigation';
import { MoneyValue } from '@/components/financial-fields';
import { CollectionState } from '@/components/collection-state';
import { openingSchema } from '@/domain/money/opening';
import { OpeningSummary } from '@/components/opening-summary';
import { OpeningProposal } from './opening-proposal';
import { OpeningDecision } from './opening-decision';
import { PageHeader, ContentPanel } from '@/components/page-layout';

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
    bank_paid_on: civilDate.nullable(),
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
  const [balances, people, payments, opening] = await Promise.all([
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
      .select('id,amount,paid_on,bank_paid_on,status', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .order('posting_date', { ascending: false })
      .order('id')
      .range((page - 1) * 20, page * 20 - 1),
    client
      .from('opening_balances_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .neq('status', 'REVERSED')
      .maybeSingle(),
  ]);
  const last = Math.max(1, Math.ceil((payments.count ?? 0) / 20));
  if (!payments.error && payments.count !== null && page > last) redirect(href(last));
  const parsedBalances = balancesSchema.safeParse(balances.data),
    rows = rowsSchema.safeParse(payments.data);
  const initial = opening.data
    ? openingSchema.safeParse({
        id: opening.data.id,
        date: opening.data.date,
        postingDate: opening.data.posting_date,
        credits: [opening.data.credit_a, opening.data.credit_b],
        members: [opening.data.member_a, opening.data.member_b],
        proposedBy: opening.data.proposed_by,
        acceptedBy: opening.data.accepted_by,
        status: opening.data.status,
        version: opening.data.version,
      })
    : null;
  const openingNames = (
    initial?.success
      ? initial.data.members.map(
          (id) =>
            people.data?.find((m) => m.id === id)?.profiles.display_name ??
            'Integrante não disponível',
        )
      : people.data?.map((m) => m.profiles.display_name)
  ) as [string, string];
  return (
    <section className="stack">
      <PageHeader
        title="Acerto do casal"
        description="Créditos e pagamentos de todos os períodos."
        actions={
          <Link className="action-link" href={`/app/lancamentos?${shell}`}>
            Consultar movimentos de caixa
          </Link>
        }
      />

      {balances.error ||
      people.error ||
      !parsedBalances.success ||
      people.data?.length !== 2 ||
      !people.data.every((m) => parsedBalances.data.some((b) => b.member_id === m.id)) ? (
        <CollectionState state="error" />
      ) : (
        <ul className="summary-grid">
          {people.data.map((person) => {
            const balance = parsedBalances.data.find((b) => b.member_id === person.id)!;
            return (
              <li className="surface stack" key={person.id} data-testid={`balance-${person.id}`}>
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
      <FormPanel
        title={`Saldo inicial e decisões${initial?.success && initial.data.status === 'PENDING' ? ' · aguardando aceite' : ''}`}
        defaultOpen={Boolean(
          opening.error ||
          people.error ||
          people.data?.length !== 2 ||
          (opening.data && !initial?.success) ||
          (initial?.success && initial.data.status === 'PENDING'),
        )}
      >
        {opening.error ||
        people.error ||
        people.data?.length !== 2 ||
        (opening.data && !initial?.success) ? (
          <CollectionState state="error" />
        ) : initial?.success ? (
          <section>
            <OpeningSummary
              value={initial.data}
              status={initial.data.status}
              names={openingNames}
            />
            <p>
              Proposto por{' '}
              {people.data.find((m) => m.id === initial.data.proposedBy)?.profiles.display_name ??
                'Integrante não disponível'}
              .
              {initial.data.acceptedBy &&
                ` Aceito por ${people.data.find((m) => m.id === initial.data.acceptedBy)?.profiles.display_name ?? 'Integrante não disponível'}.`}
            </p>
            {initial.data.status === 'PENDING' &&
              initial.data.proposedBy !== membership.member_id && (
                <OpeningDecision
                  key={`${initial.data.id}:${initial.data.version}:ACCEPT`}
                  mode="ACCEPT"
                  entry={initial.data}
                  names={openingNames}
                />
              )}
            <OpeningDecision
              key={`${initial.data.id}:${initial.data.version}:REVERSE`}
              mode="REVERSE"
              entry={initial.data}
              names={openingNames}
            />
          </section>
        ) : (
          <OpeningProposal names={openingNames} />
        )}
        <Link className="action-link" href={`/app/configuracoes?tipo=opening.propose&${shell}`}>
          Histórico do saldo inicial
        </Link>{' '}
      </FormPanel>
      <ContentPanel title="Pagamentos registrados" flush>
        {payments.error || payments.count === null || !rows.success ? (
          <CollectionState state="error" />
        ) : !rows.data.length ? (
          <CollectionState state="empty" />
        ) : (
          <>
            <PaymentCollection
              rows={rows.data.map(({ bank_paid_on, paid_on, ...row }) => ({
                ...row,
                paid_on: bank_paid_on ?? paid_on,
              }))}
              shell={`${shell}&pagina=${page}`}
              pagination={{
                page,
                total: payments.count,
                pageSize: 20,
                previousHref: page > 1 ? href(page - 1) : null,
                nextHref: page < last ? href(page + 1) : null,
              }}
            />
          </>
        )}
      </ContentPanel>
    </section>
  );
}
