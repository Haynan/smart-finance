// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { DataTable } from '@/components/data-table';
import { AuditHistory } from '@/components/audit-history';
import { MoneyValue } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';

afterEach(cleanup);
const rows = [
  { id: 'physical-1', name: 'Compra sintética', eligible: true },
  { id: 'physical-2', name: 'Origem histórica', eligible: false },
];
const columns = [{ accessorKey: 'name', header: 'Descrição' }];

it('valor máximo mantém todos os dígitos e privacidade não revela o tamanho do valor', () => {
  const { rerender } = render(<MoneyValue cents="999999999999999" />);
  expect(screen.getByText(/R\$\s9\.999\.999\.999\.999,99/)).toHaveAttribute(
    'data-extended',
    'true',
  );
  rerender(
    <HiddenValues value={true}>
      <MoneyValue cents="999999999999999" />
    </HiddenValues>,
  );
  expect(screen.getByText('Valor oculto')).not.toHaveAttribute('data-extended');
  expect(document.body.textContent).not.toContain('999,99');
  rerender(<MoneyValue cents={null} />);
  expect(screen.getByText('Não disponível')).toBeVisible();
});

it('consulta sem seleção não apresenta checkboxes, contagens de seleção ou paginação fictícia', () => {
  render(
    <DataTable
      rows={rows}
      columns={columns}
      caption="Consulta"
      card={(row) => <p>{row.name}</p>}
    />,
  );
  expect(screen.getByRole('table', { name: 'Consulta' })).toBeInTheDocument();
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  expect(screen.queryByText(/selecionados nesta página/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole('navigation', { name: 'Paginação dos registros' }),
  ).not.toBeInTheDocument();
});

it('seleção controlada usa rótulos humanos e seleciona apenas registros elegíveis desta página', () => {
  const changed = vi.fn();
  function Collection() {
    const [ids, setIds] = useState(['outra-pagina']);
    return (
      <DataTable
        rows={rows}
        columns={columns}
        caption="Conferência"
        card={(row) => <p>{row.name}</p>}
        selection={{
          selectedIds: ids,
          onChange: (next) => {
            changed(next);
            setIds(next);
          },
          getRowLabel: (row) => row.name,
          isRowSelectable: (row) => row.eligible,
        }}
      />
    );
  }
  render(<Collection />);
  const table = screen.getByRole('table', { name: 'Conferência' });
  expect(
    within(table).getByRole('checkbox', { name: 'Selecionar Compra sintética' }),
  ).not.toBeChecked();
  expect(within(table).queryByRole('checkbox', { name: /physical-/ })).not.toBeInTheDocument();
  expect(
    within(table).getByRole('checkbox', { name: 'Selecionar Origem histórica' }),
  ).toBeDisabled();
  fireEvent.click(screen.getByLabelText('Selecionar esta página (1 registro)'));
  expect(changed).toHaveBeenLastCalledWith(['physical-1']);
  expect(screen.getByRole('status')).toHaveTextContent('1 selecionado nesta página');
  fireEvent.click(screen.getByRole('button', { name: 'Limpar seleção' }));
  expect(changed).toHaveBeenLastCalledWith([]);
});

it('paginação contextual conserva filtro e conta o universo, sem confundir com linhas da página', () => {
  render(
    <DataTable
      rows={rows}
      columns={columns}
      caption="Consulta paginada"
      card={(row) => <p>{row.name}</p>}
      pagination={{
        page: 2,
        total: 101,
        pageSize: 50,
        previousHref: '/app?pagina=1&conta=b',
        nextHref: '/app?pagina=3&conta=b',
      }}
    />,
  );
  expect(screen.getByText('Página 2 de 3 · 101 registros no filtro')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Próxima página' })).toHaveAttribute(
    'href',
    '/app?pagina=3&conta=b',
  );
});

it('histórico somente leitura não oferece seleção e conserva reversões, filtros e paginação', () => {
  const props = {
    rows: [
      {
        id: 'audit-1',
        action: 'transaction.manual',
        reason: 'Registro sintético',
        created_at: '2050-11-10T12:00:00Z',
        reverses: 'audit-original',
      },
    ],
    page: 2,
    total: 11,
    previousHref: '/app/configuracoes?tipo=transaction.manual&pagina=1',
    nextHref: '/app/configuracoes?tipo=transaction.manual&pagina=3',
  };
  const { rerender } = render(
    <AuditHistory {...props} returnHref="/app/configuracoes?tipo=transaction.manual" />,
  );
  expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
  expect(screen.queryByText(/selecionad[oa]s? nesta página/)).not.toBeInTheDocument();
  const table = screen.getByRole('table', { name: 'Alterações registradas' });
  expect(within(table).getByText(/Reversão/)).toBeInTheDocument();
  expect(within(table).getByRole('link')).toHaveAttribute(
    'href',
    '/app/configuracoes/historico/audit-1?voltar=%2Fapp%2Fconfiguracoes%3Ftipo%3Dtransaction.manual',
  );
  expect(screen.getByText('Página 2 de 3 · 11 registros no filtro')).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Próxima página' })).toHaveAttribute(
    'href',
    '/app/configuracoes?tipo=transaction.manual&pagina=3',
  );
  rerender(<AuditHistory {...props} returnHref="/app/configuracoes?tipo=todos" />);
  expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  expect(within(table).getByRole('link')).toHaveAttribute(
    'href',
    '/app/configuracoes/historico/audit-1?voltar=%2Fapp%2Fconfiguracoes%3Ftipo%3Dtodos',
  );
  expect(screen.getByRole('navigation', { name: 'Paginação dos registros' })).toBeInTheDocument();
});
