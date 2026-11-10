// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import {
  TransferAudit,
  TransferNotice,
  TransferSummary,
} from '@/app/app/lancamentos/transfer-summary';
import { HiddenValues } from '@/components/privacy';
import type { ManualCatalog } from '@/server/manual-catalog';
import type { TransferLeg, TransferPreview, TransferRecord } from '@/domain/transfers';
import { transferPreview, transferReversalPreview } from '../fixtures/transfers';

afterEach(cleanup);
test('US-05-03: auditoria apresenta base antes/depois e original preservado ao desfazer', () => {
  render(
    <TransferAudit
      changes={{
        before: { ...transferPreview, id: transferReversalPreview.id, version: 1 },
        after: transferReversalPreview,
      }}
      catalog={catalog}
      shell="periodo=2026-11"
    />,
  );
  expect(screen.getByTestId('transfer-audit')).toHaveTextContent('Antes do desfazimento');
  expect(screen.getByTestId('transfer-audit')).toHaveTextContent('Após o desfazimento');
  expect(screen.getByTestId('transfer-audit')).toHaveTextContent('Vínculo desfeito');
  expect(
    screen.getByRole('link', { name: 'Ver operação preservada no histórico' }),
  ).toHaveAttribute(
    'href',
    `/app/lancamentos/${transferPreview.outgoing.id}/vinculo?periodo=2026-11&vinculo=${transferReversalPreview.id}`,
  );
  expect(screen.getByTestId('transfer-audit')).toHaveTextContent('não confirma quitação nem baixa');
});
const a = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const b = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const id = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: a, name: 'Pessoa A' },
    { id: b, name: 'Pessoa B' },
  ],
};
const outgoing: TransferLeg = {
  id,
  version: 1,
  description: 'Movimento sintético de saída',
  date: '2026-11-30',
  cents: '10001',
  accountId: id,
  accountName: 'Conta de A',
  accountType: 'BANK',
  ownership: 'INDIVIDUAL',
  ownerId: a,
  direction: 'OUT',
  status: 'PENDING',
  source: 'CSV',
  economicType: 'OWN_TRANSFER',
  reviewState: 'CONFIRMED',
  needsReview: false,
  importUndoneAt: null,
  hasObligation: false,
  hasPayment: false,
  periodClosed: false,
  activeTransferId: null,
};
const incoming: TransferLeg = {
  ...outgoing,
  id: otherId,
  description: 'Movimento sintético de entrada',
  date: '2026-12-01',
  accountId: otherId,
  accountName: 'Conta conjunta',
  ownership: 'JOINT',
  ownerId: null,
  direction: 'IN',
  status: 'POSTED',
};
const preview: TransferPreview = {
  id: null,
  version: 0,
  kind: 'OWN_TRANSFER',
  cents: '10001',
  state: 'PENDING_COUNTERPART',
  outgoing,
  incoming: null,
  fromMemberId: null,
  toMemberId: null,
  incomeDelta: '0',
  consumptionDelta: '0',
  cashEffects: [
    {
      transactionId: id,
      accountId: id,
      centsSigned: '-10001',
      status: 'PENDING',
      accountType: 'BANK',
    },
  ],
  warnings: ['COUNTERPART_PENDING', 'BANK_PENDING'],
};

test('US-05-03: ponta única mostra finalidade, titularidade e pendência separada do banco', () => {
  render(<TransferSummary value={preview} catalog={catalog} />);
  expect(screen.getByText('Contraparte pendente')).toBeVisible();
  expect(screen.getByText('Transferência entre contas próprias')).toBeVisible();
  expect(screen.getByText(/Titularidade: individual de Pessoa A/)).toBeVisible();
  expect(screen.getByText(/Estado bancário: Pendente/)).toBeVisible();
  expect(
    screen.getByText(/não confirma quitação nem baixa o saldo entre integrantes/),
  ).toBeVisible();
  expect(screen.getAllByText(/100,01/).length).toBeGreaterThan(0);
});

test('US-05-03: duas pontas preservam datas, conta conjunta e originais sem somar valor duas vezes', () => {
  render(
    <TransferSummary
      value={{ ...preview, state: 'LINKED', incoming, warnings: ['PATRIMONIAL_FAMILY'] }}
      catalog={catalog}
    />,
  );
  expect(screen.getByText('Duas pontas vinculadas')).toBeVisible();
  expect(screen.getByText(/movimentação patrimonial da família/i)).toBeVisible();
  expect(screen.getByText(/Titularidade: conjunta da família/)).toBeVisible();
  expect(screen.getByText(/30\/11\/2026/)).toBeVisible();
  expect(screen.getByText(/01\/12\/2026/)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Ver original da saída' })).toHaveAttribute(
    'href',
    `/app/lancamentos/${id}`,
  );
  expect(screen.getByRole('link', { name: 'Ver original da entrada' })).toHaveAttribute(
    'href',
    `/app/lancamentos/${otherId}`,
  );
  expect(screen.getByText(/Uma operação, duas pontas/)).toBeVisible();
});

test('US-05-03: divergência derivada e privacidade preservam identidade e estado do vínculo', () => {
  render(
    <HiddenValues.Provider value>
      <TransferNotice
        value={{
          ...preview,
          id,
          version: 2,
          state: 'LINKED',
          incoming,
          needsReview: true,
          householdId: id,
          createdBy: a,
          createdAt: '2026-11-30T12:00:00Z',
          updatedAt: '2026-11-30T12:00:00Z',
          reversedAt: null,
          outgoingBasis: {
            accountId: outgoing.accountId,
            accountType: outgoing.accountType,
            direction: outgoing.direction,
            cents: '10001',
            currency: 'BRL',
            date: outgoing.date,
            economicType: outgoing.economicType,
          },
          incomingBasis: {
            accountId: incoming.accountId,
            accountType: incoming.accountType,
            direction: incoming.direction,
            cents: '10001',
            currency: 'BRL',
            date: incoming.date,
            economicType: incoming.economicType,
          },
        }}
        href={`/app/lancamentos/${id}/vinculo?periodo=2026-11`}
      />
    </HiddenValues.Provider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('Origem alterada após o vínculo');
  expect(screen.getByRole('link', { name: 'Revisar vínculo entre movimentos' })).toHaveAttribute(
    'href',
    `/app/lancamentos/${id}/vinculo?periodo=2026-11&ocultar=1`,
  );
  expect(document.body.textContent).not.toContain('100,01');
});

test.each([
  { cents: '12001', currentValue: '120,01' },
  { cents: null, currentValue: 'Não disponível' },
])(
  'US-05-03: histórico desfeito distingue base financeira aprovada do valor atual $cents',
  ({ cents, currentValue }) => {
    const basis = {
      accountId: otherId,
      accountType: 'BANK',
      direction: 'IN',
      cents: '10001',
      currency: 'BRL',
      date: '2026-11-30',
      economicType: 'OWN_TRANSFER',
    } as const;
    const record: TransferRecord = {
      ...preview,
      id,
      version: 3,
      state: 'REVERSED',
      outgoing: null,
      incoming: { ...incoming, economicType: 'INCOME', cents, date: '2026-12-02' },
      householdId: id,
      createdBy: a,
      createdAt: '2026-11-30T12:00:00Z',
      updatedAt: '2026-12-02T12:00:00Z',
      reversedAt: '2026-12-01T12:00:00Z',
      needsReview: true,
      outgoingBasis: null,
      incomingBasis: basis,
      cashEffects: [
        {
          transactionId: incoming.id,
          accountId: incoming.accountId,
          centsSigned: cents,
          status: 'POSTED',
          accountType: 'BANK',
        },
      ],
      warnings: ['COUNTERPART_PENDING', 'CLASSIFICATION_PRESERVED'],
    };
    render(<TransferSummary value={record} catalog={catalog} />);
    const approved = screen.getByText('Base aprovada do vínculo').closest('details')!;
    expect(approved).toHaveTextContent('100,01');
    expect(approved).toHaveTextContent('30/11/2026');
    expect(approved).toHaveTextContent('Transferência entre contas próprias');
    expect(approved).not.toHaveTextContent('120,01');
    expect(screen.getAllByText(new RegExp(currentValue)).length).toBeGreaterThan(0);
    expect(screen.getByText(/Classificação: Renda/)).toBeVisible();
    expect(screen.getByText(/02\/12\/2026/)).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Origem alterada após o vínculo');
  },
);
