'use client';

import { DataTable } from '@/components/data-table';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { formatCivil } from '@/domain/dates/civil';
import type { FinancialCategoryPage } from '@/domain/financial-report';
import { reportHref } from './report-navigation';

const sources = {
  OBLIGATION: '/app/compromissos',
  OCCURRENCE: '/app/compromissos/calendario',
  TRANSACTION: '/app/lancamentos',
  CARD_REFUND: '/app/contas/faturas',
} as const;
const labels = {
  OBLIGATION: 'Obrigação',
  OCCURRENCE: 'Ocorrência',
  TRANSACTION: 'Movimento de caixa',
  CARD_REFUND: 'Estorno de cartão',
} as const;

export function ReportCategoryDetail({
  category,
  shell,
  basePage,
}: {
  category: FinancialCategoryPage;
  shell: string;
  basePage: number;
}) {
  const token = category.id ?? 'sem-categoria';
  const rows = category.rows.map((item) => ({
    ...item,
    sourceId: item.id,
    id: `${item.kind}:${item.id}`,
  }));
  const source = (row: (typeof rows)[number]) => {
    const path = sources[row.kind];
    const record = row.kind === 'CARD_REFUND' ? row.billId : row.sourceId;
    const name = record ? `Ver origem de ${row.description}` : 'Consultar faturas';
    return (
      <Button asChild variant="ghost" size="icon" aria-label={name} title={name}>
        <PrivateLink href={`${path}${record ? `/${record}` : ''}?${shell}`}>
          <Icon name="arrow-right" />
        </PrivateLink>
      </Button>
    );
  };
  const last = Math.ceil(category.total / category.pageSize);
  const href = (page: number) =>
    reportHref(shell, { page: basePage, category: token, categoryPage: page });

  return (
    <ContentPanel
      title={`Lançamentos de ${category.name}`}
      description="Origens do gasto apurado na competência."
      actions={
        <PrivateLink className="action-link" href={reportHref(shell, { page: basePage })}>
          Voltar às categorias
        </PrivateLink>
      }
    >
      {category.basis === 'LEGACY' ? (
        <p role="status">Dados detalhados indisponíveis para este fechamento.</p>
      ) : (
        <div className="stack">
          {category.basis === 'CLOSED' && (
            <p className="status">Competência fechada · dados do snapshot</p>
          )}
          <DataTable
            rows={rows}
            caption={`Origens em ${category.name}`}
            pagination={
              last > 1
                ? {
                    page: category.page,
                    pageSize: category.pageSize,
                    total: category.total,
                    previousHref: category.page > 1 ? href(category.page - 1) : null,
                    nextHref: category.page < last ? href(category.page + 1) : null,
                  }
                : undefined
            }
            columns={[
              {
                id: 'origin',
                header: 'Origem',
                cell: ({ row }) => (
                  <span className="wrap-anywhere">{row.original.description}</span>
                ),
              },
              { id: 'kind', header: 'Base', cell: ({ row }) => labels[row.original.kind] },
              { id: 'date', header: 'Data', cell: ({ row }) => formatCivil(row.original.date) },
              {
                id: 'value',
                header: 'Valor',
                cell: ({ row }) => <MoneyValue cents={row.original.cents} />,
              },
              { id: 'detail', header: 'Detalhe', cell: ({ row }) => source(row.original) },
            ]}
            card={(row) => (
              <div className="stack">
                <h3 className="wrap-anywhere">{row.description}</h3>
                <p>
                  {labels[row.kind]} · {formatCivil(row.date)}
                </p>
                <MoneyValue cents={row.cents} />
                {source(row)}
              </div>
            )}
          />
        </div>
      )}
    </ContentPanel>
  );
}
