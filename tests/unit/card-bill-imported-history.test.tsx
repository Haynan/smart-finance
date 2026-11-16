import { beforeEach, expect, test, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ImportedHistory from '@/app/app/configuracoes/conexoes/[connectionId]/page';
import { normalizeBill } from '@/domain/provider-data';
import { family, account, alias, bill, sourceId, instant } from '../fixtures/card-bills';

const mocks = vi.hoisted(() => ({ access: vi.fn(), catalog: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/access', () => ({ privatePage: mocks.access }));
vi.mock('@/server/manual-catalog', () => ({ readManualCatalog: mocks.catalog }));
vi.mock('@/lib/env/server', () => ({ env: { PLUGGY_MODE: 'mock' } }));
vi.mock('@/app/app/configuracoes/conexoes/import-form', () => ({ ImportForm: () => null }));
vi.mock('@/app/app/configuracoes/conexoes/sync-controls', () => ({ SyncControls: () => null }));
vi.mock('@/app/app/configuracoes/conexoes/connection-state-form', () => ({
  ConnectionStateForm: () => null,
}));
vi.mock('@/app/app/configuracoes/conexoes/connection-status', () => ({
  ConnectionStatus: () => null,
}));
vi.mock('@/components/private-link', () => ({
  PrivateLink: ({ children, ...props }: React.ComponentProps<'a'>) => <a {...props}>{children}</a>,
}));

function setup(data: ReturnType<typeof normalizeBill>) {
  const responses: Record<string, unknown> = {
    bank_connections_read: {
      data: {
        id: bill,
        household_id: family,
        owner_id: family,
        slot: 'A',
        mode: 'mock',
        item_id: bill,
        connector_id: 0,
        connector_name: 'Conexão sintética',
        status: 'ACTIVE',
        provider_status: 'UPDATED',
        consent_expires_at: null,
        last_attempt_at: instant,
        last_success_at: null,
        last_error_code: null,
        failure_kind: null,
        version: 1,
      },
      error: null,
    },
    external_account_refs_read: {
      data: [{ id: alias, account_id: account, valid_until: null }],
      count: 1,
      error: null,
    },
    imported_bills_read: {
      data: [{ id: sourceId, account_id: account, data }],
      count: 1,
      error: null,
    },
  };
  mocks.access.mockResolvedValue({
    membership: { household_id: family, member_id: family },
    client: {
      from: (name: string) => {
        const result = responses[name] ?? { data: [], error: null, count: 0 };
        const query = {
          select: () => query,
          eq: () => query,
          order: () => query,
          in: () => query,
          range: async () => result,
          limit: async () => result,
          maybeSingle: async () => result,
          then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
        };
        return query;
      },
    },
  });
  mocks.catalog.mockResolvedValue({
    accounts: [{ id: account, name: 'Cartão sintético', type: 'CREDIT_CARD' }],
  });
}
beforeEach(() => vi.clearAllMocks());
test('histórico legado mostra vencimento e valor ausentes sem formatar null', async () => {
  setup(normalizeBill({ id: 'incompleta', totalAmountCurrencyCode: 'BRL' }));
  const html = renderToStaticMarkup(
    await ImportedHistory({
      params: Promise.resolve({ connectionId: bill }),
      searchParams: Promise.resolve({}),
    }),
  );
  expect(html).toContain('vencimento Não informado');
  expect(html).toContain('Cobertura não informada');
  expect(html).not.toContain('Tentar novamente');
  expect(html).not.toContain('0,00');
});
test('histórico continua apresentando vencimento civil e valor conhecidos', async () => {
  setup(
    normalizeBill({
      id: 'completa',
      totalAmountCurrencyCode: 'BRL',
      dueDate: '2058-04-10',
      totalAmount: '100',
    }),
  );
  const html = renderToStaticMarkup(
    await ImportedHistory({
      params: Promise.resolve({ connectionId: bill }),
      searchParams: Promise.resolve({}),
    }),
  );
  expect(html).toContain('vencimento 10/04/2058');
  expect(html).toContain('100,00');
});
