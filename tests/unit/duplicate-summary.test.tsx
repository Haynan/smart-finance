// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import {
  DuplicateComparison,
  DuplicateMergeEffect,
  DuplicateAudit,
} from '@/app/app/lancamentos/duplicate-summary';
import { duplicateSideSchema } from '@/domain/transaction-duplicates';
import {
  duplicateCandidate,
  duplicatePreview,
  duplicateReversal,
  canonicalC,
  mergeId,
} from '../fixtures/transaction-duplicates';
import type { ManualCatalog } from '@/server/manual-catalog';
afterEach(cleanup);
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Pessoa A' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Pessoa B' },
  ],
};

test('US-05-04: comparação separa evidência física A da identidade efetiva C e seu grafo', () => {
  const root = {
    ...duplicateCandidate.first.transaction,
    id: canonicalC,
    description: 'Identidade C sintética',
  };
  const first = duplicateSideSchema.parse({
    ...duplicateCandidate.first,
    identity: {
      transactionId: duplicateCandidate.first.transaction.id,
      canonicalId: canonicalC,
      shadowMergeId: mergeId,
      shadowMergeVersion: 1,
    },
    effectiveTransaction: root,
    financial: {
      obligations: [{ id: mergeId, version: 1, cents: '10001' }],
      payment: { id: mergeId, version: 1, status: 'CONFIRMED' },
      transfer: null,
      periodClosed: false,
    },
  });
  render(
    <DuplicateComparison
      candidate={{ ...duplicateCandidate, first }}
      catalog={catalog}
      query="periodo=2026-11&pagina=2"
    />,
  );
  const physical = screen.getByTestId('duplicate-side-first');
  expect(physical).toHaveTextContent('Compra sintética');
  expect(physical).toHaveTextContent('Identidade C sintética');
  expect(physical).toHaveTextContent('Identidade efetiva');
  expect(
    within(physical).getByRole('link', { name: 'Ver identidade ativa deste movimento' }),
  ).toHaveAttribute('href', `/app/lancamentos/${canonicalC}?periodo=2026-11&pagina=2`);
  expect(physical).toHaveTextContent('Pagamento confirmado');
  expect(within(physical).getByRole('link', { name: 'Ver compra vinculada 1' })).toHaveAttribute(
    'href',
    `/app/compromissos/${mergeId}?periodo=2026-11&pagina=2`,
  );
});

test('US-05-04: decisão efetiva pendente é distinta da decisão histórica anteriormente registrada', () => {
  render(
    <DuplicateComparison
      candidate={{
        ...duplicateCandidate,
        state: 'DISTINCT',
        effectiveState: 'OPEN',
        decisionReason: 'Decisão antes de reverter associação',
      }}
      catalog={catalog}
      query=""
    />,
  );
  expect(screen.getByText('Revisão pendente')).toBeVisible();
  expect(screen.getByRole('status')).toHaveTextContent(
    'decisão anterior não se aplica às identidades atuais',
  );
  expect(screen.getByText(/Decisão antes de reverter associação/)).toBeVisible();
});

test('US-05-04: prévia de mesclagem mostra contagem ativa e fluxo ocultado sem apagar origens', () => {
  const categoryId = '99999999-9999-4999-8999-999999999999';
  const preview = {
    ...duplicatePreview,
    hiddenCash: duplicatePreview.hiddenCash
      ? { ...duplicatePreview.hiddenCash, centsSigned: '10001' }
      : null,
    first: {
      ...duplicatePreview.first,
      transaction: { ...duplicatePreview.first.transaction, direction: 'IN' as const },
    },
    second: {
      ...duplicatePreview.second,
      transaction: {
        ...duplicatePreview.second.transaction,
        direction: 'IN' as const,
        economicType: 'INCOME' as const,
        reviewState: 'CONFIRMED' as const,
        categoryId,
        operatorId: catalog.members[1].id,
      },
    },
  };
  render(
    <DuplicateMergeEffect
      preview={preview}
      catalog={{
        ...catalog,
        categories: [
          { id: categoryId, name: 'Renda sintética', kind: 'INCOME', archived: false, version: 1 },
        ],
      }}
      query=""
    />,
  );
  expect(screen.getByTestId('duplicate-effect')).toHaveTextContent('Identidades ativas: 2 → 1');
  expect(screen.getByTestId('duplicate-effect')).toHaveTextContent('R$');
  expect(screen.getByTestId('duplicate-effect')).toHaveTextContent('100,01');
  expect(screen.getByTestId('duplicate-effect')).toHaveTextContent('não confirma pagamento');
  expect(screen.getByTestId('duplicate-effect')).toHaveTextContent(
    'originais e vínculos físicos permanecem preservados',
  );
  expect(screen.getByTestId('duplicate-effect')).toHaveTextContent(
    'Classificação ativa após mesclar: Renda · Classificação confirmada',
  );
  expect(screen.getByTestId('duplicate-effect')).toHaveTextContent(
    'Categoria ativa: Renda sintética',
  );
  expect(screen.getByTestId('duplicate-effect')).toHaveTextContent(
    'Responsável operacional ativo: Pessoa B',
  );
});

test('US-05-04: auditoria de reversão distingue aprovação original de dependências atuais', () => {
  render(
    <DuplicateAudit
      action="transaction.merge_reverse"
      changes={{ before: duplicatePreview, after: duplicateReversal }}
      catalog={catalog}
      query="periodo=2026-11"
    />,
  );
  const audit = screen.getByTestId('duplicate-audit');
  expect(audit).toHaveTextContent('Base aprovada anteriormente');
  expect(audit).toHaveTextContent('Dados atuais conferidos ao desfazer');
  expect(audit).toHaveTextContent('Identidades ativas: 2 → 1');
  expect(audit).toHaveTextContent('Identidades ativas: 1 → 2');
  expect(screen.getByRole('link', { name: 'Ver revisão desta coincidência' })).toHaveAttribute(
    'href',
    `/app/lancamentos/duplicados/${duplicateCandidate.id}?periodo=2026-11&mesclagem=${mergeId}`,
  );
});
