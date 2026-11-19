'use client';

import { useContext } from 'react';
import { DataTable } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatPeriod } from '@/domain/dates/civil';
import type { FinancialReport } from '@/domain/financial-report';
import { reportHref } from './report-navigation';

type Categories = FinancialReport['categories'];
type CategoryRow = Categories['rows'][number] & { id: string };

function ExpenseChart({ rows, period }: { rows: CategoryRow[]; period: string }) {
  const hidden = useContext(HiddenValues);
  if (hidden || rows.length === 0) return null;
  const amounts = rows.map(({ expenseCents }) => BigInt(expenseCents));
  let lower = 0n;
  let upper = 0n;
  for (const value of amounts) {
    if (value < lower) lower = value;
    if (value > upper) upper = value;
  }
  const range = upper - lower;
  if (range === 0n) return null;

  function percent(amount: bigint) {
    const scaled = (amount * 10_000n) / range;
    return `${scaled / 100n}.${String(scaled % 100n).padStart(2, '0')}%`;
  }

  return (
    <figure aria-label="Gráfico de gastos por categoria" className="stack">
      <figcaption className="grid gap-1 text-sm text-muted-foreground">
        <span>Gastos apurados em BRL · {formatPeriod(period.slice(0, 7))}</span>
        <span>Consumo reconhecido + ajustes da competência</span>
      </figcaption>
      <ul className="grid gap-3">
        {rows.map((row, index) => {
          const value = amounts[index];
          const offset = (value < 0n ? value : 0n) - lower;
          return (
            <li key={row.id} className="grid min-w-0 gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 wrap-anywhere">{row.name}</span>
                <MoneyValue cents={row.expenseCents} />
              </div>
              <div aria-hidden="true" className="relative h-2 overflow-hidden rounded bg-muted">
                <div
                  className="absolute inset-y-0 w-px bg-muted-foreground"
                  style={{ left: percent(-lower) }}
                />
                <div
                  className={`absolute inset-y-0 rounded ${value < 0n ? 'bg-muted-foreground' : 'bg-primary'}`}
                  style={{ left: percent(offset), width: percent(value < 0n ? -value : value) }}
                />
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex flex-wrap justify-between gap-2 text-sm text-muted-foreground">
        <span>Escala da página</span>
        <span>
          <MoneyValue cents={lower.toString()} /> a <MoneyValue cents={upper.toString()} />
        </span>
      </div>
    </figure>
  );
}

function CategoryBudget({ row }: { row: CategoryRow }) {
  const remaining =
    row.limitCents === null || row.unknownCount > 0
      ? null
      : String(BigInt(row.limitCents) - BigInt(row.expenseCents));
  return (
    <dl className="grid gap-2">
      <div>
        <dt>Limite de orçamento</dt>
        <dd>
          {row.limitCents === null ? 'Sem limite definido' : <MoneyValue cents={row.limitCents} />}
        </dd>
      </div>
      <div>
        <dt>Previsto conhecido</dt>
        <dd>
          <MoneyValue cents={row.knownCents} />
        </dd>
      </div>
      {row.estimatedCents !== '0' && (
        <div>
          <dt>Estimativa</dt>
          <dd>
            <MoneyValue cents={row.estimatedCents} />
          </dd>
        </div>
      )}
      {remaining !== null && (
        <div>
          <dt>Saldo do limite</dt>
          <dd>
            <MoneyValue cents={remaining} />
          </dd>
        </div>
      )}
      {row.unknownCount > 0 && (
        <div>
          <dt>Itens sem valor conhecido</dt>
          <dd>{row.unknownCount}</dd>
        </div>
      )}
    </dl>
  );
}

export function ReportCategories({
  categories,
  period,
  shell,
}: {
  categories: Categories;
  period: string;
  shell: string;
}) {
  const rows = categories.rows.map((row) => ({ ...row, id: row.id ?? 'sem-categoria' }));
  const last = Math.ceil(categories.total / categories.pageSize);
  const detail = (row: CategoryRow) => {
    const name = `Ver lançamentos de ${row.name}`;
    return (
      <Button asChild variant="ghost" size="icon" aria-label={name} title={name}>
        <PrivateLink href={reportHref(shell, { page: categories.page, category: row.id })}>
          <Icon name="arrow-right" />
        </PrivateLink>
      </Button>
    );
  };

  return (
    <ContentPanel title="Gastos por categoria">
      <div className="stack">
        <ExpenseChart rows={rows} period={period} />
        <details className="disclosure">
          <summary>Como os gastos são apurados</summary>
          <p>
            Compras no cartão entram no mês da parcela. O saldo do limite é o teto cadastrado menos
            o gasto apurado.
          </p>
        </details>
        <DataTable
          caption="Gastos por categoria"
          rows={rows}
          pagination={
            last > 1
              ? {
                  page: categories.page,
                  pageSize: categories.pageSize,
                  total: categories.total,
                  previousHref:
                    categories.page > 1 ? reportHref(shell, { page: categories.page - 1 }) : null,
                  nextHref:
                    categories.page < last
                      ? reportHref(shell, { page: categories.page + 1 })
                      : null,
                }
              : undefined
          }
          columns={[
            {
              id: 'category',
              header: 'Categoria',
              cell: ({ row }) => <span className="wrap-anywhere">{row.original.name}</span>,
            },
            {
              id: 'expense',
              header: 'Gasto apurado',
              cell: ({ row }) => <MoneyValue cents={row.original.expenseCents} />,
            },
            {
              id: 'budget',
              header: 'Orçamento',
              cell: ({ row }) => <CategoryBudget row={row.original} />,
            },
            { id: 'detail', header: 'Origem', cell: ({ row }) => detail(row.original) },
          ]}
          card={(row) => (
            <div className="stack">
              <h3 className="wrap-anywhere">{row.name}</h3>
              <dl>
                <div>
                  <dt>Gasto apurado</dt>
                  <dd>
                    <MoneyValue cents={row.expenseCents} />
                  </dd>
                </div>
              </dl>
              <CategoryBudget row={row} />
              {detail(row)}
            </div>
          )}
        />
      </div>
    </ContentPanel>
  );
}
