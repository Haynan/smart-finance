// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import CardBills from '@/app/app/contas/faturas/page';
import NewCardBill from '@/app/app/contas/faturas/nova/page';
import { account, family, bill, billRecord, source } from '../fixtures/card-bills';
const mocks = vi.hoisted(() => ({
  bills: vi.fn(),
  sources: vi.fn(),
  source: vi.fn(),
  candidates: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({ client: {}, membership: { household_id: family } }),
}));
vi.mock('@/server/manual-catalog', () => ({
  readManualCatalog: async () => ({
    accounts: [{ id: account, name: 'Cartão sintético', type: 'CREDIT_CARD' }],
    members: [],
    categories: [],
  }),
}));
vi.mock('@/server/card-bills', () => ({
  readCardBills: mocks.bills,
  readCardBillSources: mocks.sources,
  readCardBillSource: mocks.source,
  readCardBillCandidates: mocks.candidates,
}));
vi.mock('@/app/app/contas/faturas/bill-editor', () => ({
  CardBillEditor: () => <div>Editor de fatura</div>,
}));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.bills.mockResolvedValue({ rows: [billRecord], count: 1, lastPage: 1 });
  mocks.sources.mockResolvedValue({ rows: [source], count: 1, lastPage: 1 });
  mocks.source.mockResolvedValue(source);
  mocks.candidates.mockResolvedValue({ rows: [], count: 0, lastPage: 1 });
});
afterEach(cleanup);
test('nova fatura manual não herda fonte nem página de compras de uma visita anterior', async () => {
  render(
    await CardBills({
      searchParams: Promise.resolve({
        conta: account,
        fonte: source.importedBillId,
        comprasPagina: '2',
        itensPagina: '3',
        periodo: '2058-03',
      }),
    }),
  );
  const href = screen.getByRole('link', { name: 'Nova fatura manual' }).getAttribute('href');
  expect(href).toContain(`conta=${account}`);
  expect(href).toContain('periodo=2058-03');
  expect(href).not.toMatch(/fonte=|comprasPagina=|itensPagina=/);
});
test('fonte de outra conta não abre confirmação e fonte existente preserva o pai do editor', async () => {
  mocks.source.mockResolvedValue({ ...source, accountId: bill });
  await expect(
    NewCardBill({
      searchParams: Promise.resolve({ conta: account, fonte: source.importedBillId }),
    }),
  ).rejects.toThrow('NOT_FOUND');
  mocks.source.mockResolvedValue({ ...source, existingBillId: bill });
  render(
    await NewCardBill({
      searchParams: Promise.resolve({ conta: account, fonte: source.importedBillId }),
    }),
  );
  expect(screen.getByText('Editor de fatura')).toBeInTheDocument();
});
test('erro de leitura não se apresenta como coleção vazia', async () => {
  mocks.bills.mockResolvedValue(null);
  render(await CardBills({ searchParams: Promise.resolve({ conta: account }) }));
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.queryByRole('table', { name: 'Faturas conferidas' })).not.toBeInTheDocument();
});
