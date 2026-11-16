import { FormPanel } from '@/components/form-panel';
// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AssociatedOriginSummary } from '@/app/app/lancamentos/origin-summary';
import { DuplicateSideSummary } from '@/app/app/lancamentos/duplicate-summary';
import { TransferSummary } from '@/app/app/lancamentos/transfer-summary';
import { transferPreviewSchema } from '@/domain/transfers';
import { AccountForm } from '@/app/app/contas/catalog-forms';
import { duplicateFirst } from '../fixtures/transaction-duplicates';
import { transferPreview } from '../fixtures/transfers';
import type { ManualCatalog } from '@/server/manual-catalog';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { ConnectionStatus } from '@/app/app/configuracoes/conexoes/connection-status';
import { PaymentSummary } from '@/components/payment-summary';
import { buildPaymentBreakdown } from '@/domain/money/payments';
import { createManualAccount } from '@/app/app/contas/actions';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/app/app/contas/actions', () => ({
  createManualAccount: vi.fn(),
  createCategory: vi.fn(),
  setCategoryArchived: vi.fn(),
}));
afterEach(cleanup);
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Pessoa A' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Pessoa B' },
  ],
};

test('US-05-05: crédito do pagamento vem antes da memória de alocações sem alterar contribuições', () => {
  const value = buildPaymentBreakdown({
    amount: '10000',
    paidOn: '2026-11-10',
    date: '2026-11-10',
    accountType: 'BANK',
    members: catalog.members.map((member) => member.id),
    contributions: ['10000', '0'],
    allocations: [
      {
        obligationId: duplicateFirst.transaction.id,
        description: 'Compra compartilhada sintética',
        cents: '10000',
        financed: ['5000', '5000'],
      },
    ],
  });
  render(
    <PaymentSummary value={value} names={['Pessoa A', 'Pessoa B']} status="PROVISIONAL" preview />,
  );
  const credit = screen.getByText('Crédito provisório de Pessoa A');
  expect(
    credit.compareDocumentPosition(
      screen.getByRole('heading', { name: 'Compra compartilhada sintética' }),
    ) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.getByText('Contribuição própria de Pessoa A')).toBeVisible();
  expect(value.credits).toEqual(['5000', '-5000']);
});

test('UX-15: origem associada apresenta data civil brasileira e mantém link para o ID físico', () => {
  render(
    <ul>
      <AssociatedOriginSummary
        origin={{ transaction: duplicateFirst.transaction, identity: duplicateFirst.identity }}
        query="periodo=2026-11"
      />
    </ul>,
  );
  expect(screen.getByText(/10\/11\/2026/)).toBeVisible();
  expect(screen.queryByText(/2026-11-10/)).not.toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Ver origem preservada' })).toHaveAttribute(
    'href',
    `/app/lancamentos/${duplicateFirst.transaction.id}?periodo=2026-11`,
  );
});

test('US-05-05: dados brutos do duplicado ficam disponíveis sob divulgação progressiva', () => {
  const raw = '2026-11-10T17:32:00Z';
  render(
    <DuplicateSideSummary
      side={{
        ...duplicateFirst,
        transaction: {
          ...duplicateFirst.transaction,
          dateSemantic: 'INSTANT',
          sourceDateRaw: raw,
          sourceInstant: raw,
        },
      }}
      catalog={catalog}
      query=""
      label="Primeira base"
    />,
  );
  for (const value of screen.getAllByText(raw)) expect(value).not.toBeVisible();
  fireEvent.click(screen.getByText('Conferir origem física preservada'));
  for (const value of screen.getAllByText(raw)) expect(value).toBeVisible();
  expect(screen.getByRole('link', { name: 'Ver origem física deste registro' })).toBeVisible();
});

test('US-05-05: efeito financeiro da transferência precede a memória das origens', () => {
  render(
    <TransferSummary
      value={transferPreviewSchema.parse(transferPreview)}
      catalog={catalog}
      shell=""
    />,
  );
  const effect = screen.getByText(/Renda adicional:/);
  const origin = screen.getByRole('heading', { name: 'Dados atuais das origens' });
  expect(effect.compareDocumentPosition(origin) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(effect).toBeVisible();
});

test('US-05-05: prévia não recolhe os efeitos de caixa por conta', () => {
  render(
    <TransferSummary
      value={transferPreviewSchema.parse(transferPreview)}
      catalog={catalog}
      shell=""
    />,
  );
  expect(screen.getByText(/Valores dos movimentos já existentes/)).toBeVisible();
});

test('US-05-05: painel recolhido conserva o mesmo formulário, rascunho e controles', async () => {
  render(
    <FormPanel title="Nova conta" defaultOpen>
      <AccountForm members={catalog.members} />
    </FormPanel>,
  );
  const field = screen.getByLabelText('Nome da conta');
  await waitFor(() => expect(field).toBeEnabled());
  fireEvent.change(field, { target: { value: 'Rascunho sintético preservado' } });
  fireEvent.click(screen.getByText('Nova conta', { exact: true }));
  expect(field).not.toBeVisible();
  fireEvent.click(screen.getByText('Nova conta', { exact: true }));
  expect(screen.getByLabelText('Nome da conta')).toBe(field);
  expect(field).toHaveValue('Rascunho sintético preservado');
});

test('US-05-05: falha recebida após recolher o painel continua visível e conserva o rascunho', async () => {
  let reject!: (reason: Error) => void;
  vi.mocked(createManualAccount).mockReturnValueOnce(
    new Promise<never>((_, fail) => {
      reject = fail;
    }),
  );
  render(
    <FormPanel title="Nova conta" defaultOpen>
      <AccountForm members={catalog.members} />
    </FormPanel>,
  );
  await waitFor(() => expect(screen.getByLabelText('Nome da conta')).toBeEnabled());
  fireEvent.change(screen.getByLabelText('Nome da conta'), {
    target: { value: 'Rascunho durante envio' },
  });
  fireEvent.change(screen.getByLabelText('Motivo do cadastro'), {
    target: { value: 'Conservar rascunho sintético' },
  });
  fireEvent.change(screen.getByLabelText('Titularidade'), { target: { value: 'JOINT' } });
  fireEvent.click(screen.getByRole('button', { name: 'Criar conta' }));
  await waitFor(() => expect(createManualAccount).toHaveBeenCalled());
  fireEvent.click(screen.getByText('Nova conta', { exact: true }));
  await act(async () => reject(new Error('Rede sintética indisponível')));
  expect(await screen.findByText(/Resultado não confirmado/)).toBeVisible();
  expect(screen.getByLabelText('Nome da conta')).toHaveValue('Rascunho durante envio');
});

test('US-05-05: resumo compacto da conexão conserva pendências fora do painel de gestão', () => {
  render(
    <ConnectionStatus
      compact
      now={Date.parse('2051-03-15T12:00:00Z')}
      connection={{
        status: 'ACTIVE',
        provider_status: 'UPDATED',
        consent_expires_at: '2051-03-14T12:00:00Z',
        last_attempt_at: '2051-03-14T12:00:00Z',
        last_success_at: '2051-03-01T12:00:00Z',
        last_error_code: 'CONSENT_EXPIRED',
        failure_kind: 'BLOCKED',
      }}
    />,
  );
  expect(screen.getByText(/Autorização vencida\. A leitura fica suspensa/)).toBeVisible();
  expect(screen.getByText(/ocorreu há mais de 24 horas/)).toBeVisible();
  expect(screen.queryByText('Última tentativa')).not.toBeInTheDocument();
});

test('US-05-05: instalação atualiza o cache público e descarta a versão antiga sem ampliar a allowlist', async () => {
  const handlers = new Map<
    string,
    (event: { waitUntil: (promise: Promise<unknown>) => void }) => void
  >();
  const addAll = vi.fn().mockResolvedValue(undefined),
    remove = vi.fn().mockResolvedValue(true);
  const open = vi.fn().mockResolvedValue({ addAll });
  runInNewContext(readFileSync('public/sw.js', 'utf8'), {
    self: {
      addEventListener: (name: string, handler: never) => handlers.set(name, handler),
      skipWaiting: vi.fn(),
      clients: { claim: vi.fn() },
    },
    caches: {
      open,
      keys: async () => ['finance-public-v1', 'finance-public-v2', 'outro-cache'],
      delete: remove,
    },
  });
  let work = Promise.resolve<unknown>(undefined);
  const event = {
    waitUntil: (promise: Promise<unknown>) => {
      work = promise;
    },
  };
  handlers.get('install')!(event);
  await work;
  expect(open).toHaveBeenCalledWith('finance-public-v3');
  expect(addAll).toHaveBeenCalledWith([
    '/offline-v1.html',
    '/icons/finance-v1-192.png',
    '/icons/finance-v1-512.png',
  ]);
  handlers.get('activate')!(event);
  await work;
  expect(remove).toHaveBeenCalledWith('finance-public-v1');
  expect(remove).toHaveBeenCalledWith('finance-public-v2');
  expect(remove).not.toHaveBeenCalledWith('outro-cache');
});
