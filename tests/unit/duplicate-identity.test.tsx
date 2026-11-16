// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RuleApplicationNotice } from '@/app/app/configuracoes/regras/rule-summary';
import { ruleApplicationSchema } from '@/domain/classification-rules';
import { ruleApplicationRow } from '../fixtures/classification-rule';
import type { ManualCatalog } from '@/server/manual-catalog';
import { DuplicateIdentityNotice } from '@/app/app/lancamentos/duplicate-summary';
import { HiddenValues } from '@/components/privacy';

vi.mock('@/app/app/configuracoes/regras/rule-controls', () => ({
  RuleUndoControl: () => <button>Desfazer classificação desta origem</button>,
}));
afterEach(cleanup);
const row = ruleApplicationRow;
const application = ruleApplicationSchema.parse({
  ...row,
  householdId: row.household_id,
  transactionId: row.transaction_id,
  ruleId: row.rule_id,
  ruleVersion: row.rule_version,
  reasonCode: row.reason_code,
  ruleSnapshot: row.rule_snapshot,
  generatedObligationId: row.generated_obligation_id,
  createdAt: row.created_at,
  undoneAt: row.undone_at,
});
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'Pessoa A' },
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Pessoa B' },
  ],
};

test('US-05-04: origem histórica mantém snapshot da regra sem controles financeiros', () => {
  render(
    <RuleApplicationNotice
      application={application}
      catalog={catalog}
      shell="periodo=2026-11"
      detailed
      readOnly
    />,
  );
  expect(screen.getByTestId('rule-application')).toHaveTextContent('Entrada sintética · versão 2');
  expect(screen.getByText('Ver regra utilizada nesta versão')).toBeVisible();
  expect(screen.getByTestId('rule-summary')).toHaveTextContent('Descrição contém: entrada');
  expect(
    screen.queryByRole('button', { name: 'Desfazer classificação desta origem' }),
  ).not.toBeInTheDocument();
});

test('US-05-04: identidade ativa preserva controle de desfazer regra', () => {
  render(<RuleApplicationNotice application={application} catalog={catalog} shell="" detailed />);
  expect(screen.getByRole('button', { name: 'Desfazer classificação desta origem' })).toBeVisible();
});

test('US-05-04: ID antigo permanece origem histórica com link canônico e filtros privados', () => {
  const transactionId = '11111111-1111-4111-8111-111111111111',
    canonicalId = '22222222-2222-4222-8222-222222222222';
  render(
    <HiddenValues.Provider value>
      <DuplicateIdentityNotice
        identity={{
          transactionId,
          canonicalId,
          shadowMergeId: '33333333-3333-4333-8333-333333333333',
          shadowMergeVersion: 1,
        }}
        query="periodo=2026-11&pagina=2&origem=CSV"
      />
    </HiddenValues.Provider>,
  );
  expect(screen.getByRole('status')).toHaveTextContent('somente leitura');
  expect(
    screen.getByRole('link', { name: 'Ver identidade ativa deste movimento' }),
  ).toHaveAttribute(
    'href',
    `/app/lancamentos/${canonicalId}?periodo=2026-11&pagina=2&origem=CSV&ocultar=1`,
  );
  expect(document.body.textContent).not.toContain(transactionId);
  expect(document.body.textContent).not.toContain(canonicalId);
});
