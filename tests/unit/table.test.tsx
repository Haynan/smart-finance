// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { existsSync } from 'node:fs';
import { MoneyValue } from '@/components/financial-fields';
import { useState } from 'react';
afterEach(cleanup);

it('US-02-03: tabela e cards preservam ausências; seleção abrange somente a página', async () => {
  expect(existsSync('src/components/data-table.tsx')).toBe(true);
  const { DataTable } = await import('@/components/data-table');
  const rows = [{ id: 'a', name: 'Registro sintético', cents: null }];
  function Conference() {
    const [selectedIds, onChange] = useState<string[]>([]);
    return (
      <DataTable
        rows={rows}
        columns={[
          { accessorKey: 'name', header: 'Registro' },
          {
            id: 'value',
            header: 'Valor',
            cell: ({ row }) => <MoneyValue cents={row.original.cents} />,
          },
        ]}
        card={(row) => (
          <>
            <h3>{row.name}</h3>
            <MoneyValue cents={row.cents} />
          </>
        )}
        caption="Registros"
        selection={{ selectedIds, onChange, getRowLabel: (row) => row.name }}
        pagination={{
          page: 2,
          total: 11,
          pageSize: 5,
          previousHref: '/app/configuracoes?pagina=1&tipo=household.rename',
          nextHref: '/app/configuracoes?pagina=3&tipo=household.rename',
        }}
      />
    );
  }
  render(<Conference />);
  expect(screen.getByRole('table', { name: 'Registros' })).toBeInTheDocument();
  expect(screen.getAllByText('Não disponível')).toHaveLength(2);
  expect(document.body.textContent).not.toContain('R$');
  expect(screen.getByRole('link', { name: 'Próxima página' })).toHaveAttribute(
    'href',
    expect.stringContaining('tipo=household.rename'),
  );
  expect(screen.getByRole('link', { name: 'Próxima página' })).toHaveAttribute(
    'title',
    'Próxima página',
  );
  expect(screen.getByRole('link', { name: 'Próxima página' }).textContent?.trim()).toBe('');
  expect(screen.getByText('Página 2 de 3 · 11 registros no filtro')).toBeInTheDocument();
  const status = screen.getByRole('status');
  const scope = screen.getByText('A seleção vale somente para esta página.');
  expect(status).toHaveTextContent('0 selecionados nesta página');
  expect(status).toHaveClass('sr-only');
  expect(status).not.toHaveAttribute('aria-hidden');
  expect(scope).toHaveClass('sr-only');
  expect(screen.queryByRole('button', { name: 'Limpar seleção' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByLabelText('Selecionar esta página (1 registro)'));
  expect(screen.getByRole('status')).toHaveTextContent('1 selecionado nesta página');
  expect(status).not.toHaveClass('sr-only');
  expect(scope).not.toHaveClass('sr-only');
  expect(screen.getByRole('button', { name: 'Limpar seleção' })).toHaveAttribute(
    'title',
    'Limpar seleção',
  );
  expect(screen.getByRole('button', { name: 'Limpar seleção' }).textContent?.trim()).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Limpar seleção' }));
  expect(screen.getByRole('status')).toHaveTextContent('0 selecionados nesta página');
  expect(status).toHaveClass('sr-only');
  expect(scope).toHaveClass('sr-only');
});

it('US-02-03: estados distinguem carregamento, vazio, falha e atraso sem inventar dados', async () => {
  expect(existsSync('src/components/collection-state.tsx')).toBe(true);
  const { CollectionState } = await import('@/components/collection-state');
  const { rerender } = render(<CollectionState state="loading" />);
  expect(screen.getByRole('status')).toHaveTextContent('Carregando');
  rerender(<CollectionState state="empty" />);
  expect(screen.getByRole('status')).toHaveTextContent('Nenhum registro');
  rerender(<CollectionState state="error" />);
  expect(screen.getByRole('alert')).toHaveTextContent('Tente novamente');
  rerender(<CollectionState state="stale" />);
  expect(screen.getByRole('status')).toHaveTextContent('Sincronização atrasada');
  rerender(<CollectionState state="missing" />);
  expect(screen.getByRole('status')).toHaveTextContent('Dado não disponível');
  expect(document.body.textContent).not.toContain('0,00');
});
