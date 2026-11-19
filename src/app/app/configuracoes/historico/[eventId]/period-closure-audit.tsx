import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import {
  closureCheckKindSchema,
  closureCheckLabels,
} from '@/app/app/acerto/fechamento/closure-contract';
import { SettlementAmount } from '@/app/app/acerto/monthly-settlement-summary';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink } from '@/components/private-link';
import { auditLabel, auditQuery, auditReturn } from '@/domain/audit';
import { civilDate, formatCivil, formatPeriod } from '@/domain/dates/civil';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { parseResult } from '@/server/commands/result';
import type { Database, Json } from '@/server/db/database.types';

const cents = z
  .string()
  .regex(/^(0|[1-9]\d*)$/)
  .nullable();
const traceable = closureCheckKindSchema.exclude(['INCOME', 'INTEGRITY']);
const periodAudit = z.object({
  period: incomePeriod,
  version: z.number().int().positive(),
  accepted: z.array(closureCheckKindSchema),
  openCount: z.number().int().nonnegative(),
  openCents: cents,
});
const exceptionPage = z.object({
  page: z.number().int().positive(),
  pageSize: z.literal(20),
  total: z.number().int().nonnegative(),
  rows: z
    .array(
      z.object({
        id: z.uuid(),
        version: z.number().int().positive(),
        target: z.enum([
          'TRANSACTION',
          'OBLIGATION',
          'OCCURRENCE',
          'PAYMENT',
          'REIMBURSEMENT',
          'CARD_BILL',
        ]),
        cents,
        dueDate: civilDate.nullable(),
      }),
    )
    .max(20),
});

const targets = {
  TRANSACTION: { path: '/app/lancamentos', label: 'lançamento' },
  OBLIGATION: { path: '/app/compromissos', label: 'obrigação' },
  OCCURRENCE: { path: '/app/compromissos/calendario', label: 'ocorrência' },
  PAYMENT: { path: '/app/acerto/pagamentos', label: 'pagamento' },
  REIMBURSEMENT: { path: '/app/acerto/reembolsos', label: 'reembolso' },
  CARD_BILL: { path: '/app/contas/faturas', label: 'fatura' },
};

export async function PeriodClosureAudit({
  action,
  after,
  client,
  eventId,
  reverses,
  search,
}: {
  action: 'period.close' | 'period.reopen';
  after: Json | undefined;
  client: SupabaseClient<Database>;
  eventId: string;
  reverses: string | null;
  search: Record<string, string | string[] | undefined>;
}) {
  const parsed = periodAudit.safeParse(after);
  if (!parsed.success)
    return <p role="alert">Não foi possível ler a competência desta alteração.</p>;
  const { period, version, accepted, openCount, openCents } = parsed.data;
  const month = period.slice(0, 7);
  const shell = shellQuery({ ...search, periodo: month });
  const history = new URLSearchParams(shell);
  if (typeof search.voltar === 'string') history.set('voltar', auditReturn(search.voltar));
  const periodLink = (id: string) => `/app/configuracoes/historico/${id}?${history}`;
  const filter = traceable.safeParse(search.excecao);
  const selected =
    action === 'period.close' && filter.success && accepted.includes(filter.data)
      ? filter.data
      : null;
  const { page } = auditQuery(search);
  const href = (check: z.infer<typeof traceable>, next: number) =>
    `${periodLink(eventId)}&excecao=${check}&pagina=${next}`;
  const response = selected
    ? await client.rpc('list_period_closure_exceptions', {
        p_period: period,
        p_version: version,
        p_kind: selected,
        p_page: page,
      })
    : null;
  const read = response && parseResult(response.error ? null : response.data, exceptionPage);
  const data = read?.ok && read.data.page === page ? read.data : null;

  return (
    <section className="stack">
      <h2>{auditLabel(action)}</h2>
      <p>
        Competência {formatPeriod(month)} · Versão {version}
      </p>
      {action === 'period.close' && (
        <>
          <p>Contas em aberto no fechamento: {openCount}</p>
          <dl className="purchase-totals">
            <SettlementAmount label="Valor em aberto conhecido" cents={openCents} />
          </dl>
          {accepted.length > 0 && (
            <>
              <h3>Exceções aceitas</h3>
              <ul>
                {accepted.map((check) => {
                  const group = traceable.safeParse(check);
                  return (
                    <li key={check}>
                      {group.success ? (
                        <PrivateLink className="action-link" href={href(group.data, 1)}>
                          Rastrear {closureCheckLabels[check].toLocaleLowerCase('pt-BR')}
                        </PrivateLink>
                      ) : (
                        closureCheckLabels[check]
                      )}
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {selected && (
            <section className="stack" aria-label={closureCheckLabels[selected]}>
              <h3>{closureCheckLabels[selected]}</h3>
              {!data ? (
                <CollectionState state="error" />
              ) : (
                <>
                  <ul className="purchase-list">
                    {data.rows.map((row) => {
                      const target = targets[row.target];
                      return (
                        <li key={row.id} className="stack">
                          <PrivateLink
                            className="action-link"
                            href={`${target.path}/${row.id}?${shell}`}
                          >
                            Abrir {target.label} {row.id.slice(0, 8)}
                          </PrivateLink>
                          <p>
                            Versão {row.version}
                            {row.dueDate && ` · Vencimento em ${formatCivil(row.dueDate)}`}
                          </p>
                          {row.cents !== null && <MoneyValue cents={row.cents} />}
                        </li>
                      );
                    })}
                  </ul>
                  <nav aria-label="Paginação das exceções aceitas" className="page-actions">
                    {page > 1 && (
                      <PrivateLink className="action-link" href={href(selected, page - 1)}>
                        Página anterior
                      </PrivateLink>
                    )}
                    {page * data.pageSize < data.total && (
                      <PrivateLink className="action-link" href={href(selected, page + 1)}>
                        Próxima página
                      </PrivateLink>
                    )}
                  </nav>
                </>
              )}
            </section>
          )}
        </>
      )}
      <PrivateLink className="action-link" href={`/app/acerto/fechamento?${shell}`}>
        Ver competência
      </PrivateLink>
      {reverses && (
        <PrivateLink className="action-link" href={periodLink(reverses)}>
          Ver fechamento original
        </PrivateLink>
      )}
    </section>
  );
}
