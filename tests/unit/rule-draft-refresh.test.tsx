// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import EditRule from '@/app/app/configuracoes/regras/[ruleId]/editar/page';
import RuleDetail from '@/app/app/configuracoes/regras/[ruleId]/page';
import NewRule from '@/app/app/configuracoes/regras/nova/page';
import type { RuleRecord } from '@/domain/classification-rules';
import type { ManualCatalog } from '@/server/manual-catalog';

const mocks = vi.hoisted(() => ({
  rule: null as RuleRecord | null,
  sourceEligible: true,
  save: vi.fn(),
  active: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: mocks.refresh, push: mocks.push }),
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({
    client: {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: { description: 'Origem sintética', account_id: null },
                error: null,
              }),
            }),
          }),
        }),
      }),
    },
    membership: { household_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
  }),
}));
vi.mock('@/server/manual-catalog', () => ({ readManualCatalog: async () => catalog }));
vi.mock('@/server/classification-rules', () => ({
  readClassificationRule: async () => mocks.rule,
  readRuleTransactionContext: async (_client: unknown, _household: string, id: string) => ({
    transactionId: id,
    counterpartyEligible: mocks.sourceEligible,
  }),
}));
vi.mock('@/app/app/configuracoes/regras/actions', () => ({
  saveRule: mocks.save,
  setRuleActive: mocks.active,
  previewRuleApplication: vi.fn(),
  applyRule: vi.fn(),
  previewRuleUndo: vi.fn(),
  undoRuleApplication: vi.fn(),
}));
const id = '11111111-1111-4111-8111-111111111111';
const source = '22222222-2222-4222-8222-222222222222';
const otherSource = '33333333-3333-4333-8333-333333333333';
const catalog: ManualCatalog = {
  accounts: [],
  categories: [],
  members: [
    { id: source, name: 'Pessoa A' },
    { id: otherSource, name: 'Pessoa B' },
  ],
};
const original: RuleRecord = {
  id,
  householdId: source,
  name: 'Regra original',
  priority: 10,
  mode: 'SUGGESTION',
  active: true,
  version: 1,
  criteria: {
    description: 'original',
    accountId: null,
    counterpartyTransactionId: source,
    minCents: null,
    maxCents: null,
  },
  classification: { economicType: 'INCOME', categoryId: null, operatorId: null, policy: null },
  dateBasisConfirmed: false,
  createdBy: source,
  createdAt: '2026-11-01T12:00:00Z',
  updatedAt: '2026-11-01T12:00:00Z',
};
const conflict = {
  ok: false,
  code: 'VERSION_CONFLICT',
  message: 'A regra mudou em outra sessão.',
  correlationId: otherSource,
};
const success = (version: number) => ({
  ok: true,
  data: { id },
  version,
  correlationId: otherSource,
});
const edit = (periodo = '2026-11') =>
  EditRule({ params: Promise.resolve({ ruleId: id }), searchParams: Promise.resolve({ periodo }) });
const detail = (perspectiva = 'casal') =>
  RuleDetail({
    params: Promise.resolve({ ruleId: id }),
    searchParams: Promise.resolve({ perspectiva }),
  });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.rule = structuredClone(original);
  mocks.sourceEligible = true;
  mocks.save.mockResolvedValue(success(2));
  mocks.active.mockResolvedValue(success(2));
});
afterEach(cleanup);
function draft() {
  fireEvent.change(screen.getByLabelText('Nome da regra'), {
    target: { value: 'Nome não enviado' },
  });
  fireEvent.change(screen.getByLabelText('Descrição contém'), {
    target: { value: 'critério não enviado' },
  });
  fireEvent.change(screen.getByLabelText('Motivo da regra'), {
    target: { value: 'Motivo ainda não enviado' },
  });
}
async function review() {
  fireEvent.click(screen.getByRole('button', { name: 'Revisar regra' }));
  return screen.findByRole('dialog');
}

test('pai de edição conserva rascunho e contraparte; conflito exige rebase explícito com nova chave', async () => {
  mocks.save.mockResolvedValueOnce(conflict).mockResolvedValueOnce(success(3));
  const { rerender } = render(await edit());
  draft();
  mocks.rule = {
    ...original,
    name: 'Nome de outra sessão',
    version: 2,
    criteria: { ...original.criteria, counterpartyTransactionId: otherSource },
  };
  rerender(await edit('2026-12'));
  expect(screen.getByLabelText('Nome da regra')).toHaveValue('Nome não enviado');
  expect(screen.getByLabelText('Descrição contém')).toHaveValue('critério não enviado');
  expect(screen.getByLabelText('Motivo da regra')).toHaveValue('Motivo ainda não enviado');
  fireEvent.click(within(await review()).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  const first = mocks.save.mock.calls[0][0];
  expect(first).toMatchObject({
    id,
    version: 1,
    reason: 'Motivo ainda não enviado',
    payload: { criteria: { counterpartyTransactionId: source } },
  });
  expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(
    'outra sessão',
  );
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(within(screen.getByRole('dialog')).getByRole('alert')).toHaveTextContent(
      'Revise os dados',
    ),
  );
  expect(mocks.save).toHaveBeenCalledTimes(1);
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Revisar regra' })).toHaveFocus());
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar base sem perder edição' }));
  expect(screen.getByLabelText('Nome da regra')).toHaveValue('Nome não enviado');
  await waitFor(() => expect(screen.getByLabelText('Nome da regra')).toHaveFocus());
  expect(screen.getByLabelText('Motivo da regra')).toHaveValue('Motivo ainda não enviado');
  fireEvent.click(within(await review()).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
  const second = mocks.save.mock.calls[1][0];
  expect(second).toMatchObject({ id, version: 2, payload: first.payload, reason: first.reason });
  expect(second.key).not.toBe(first.key);
  expect(mocks.refresh).toHaveBeenCalled();
});

test('pai atualizado com modal aberto não troca versão, motivo ou payload da prévia', async () => {
  const { rerender } = render(await edit());
  draft();
  await review();
  mocks.rule = { ...original, name: 'Alterada fora', version: 2 };
  rerender(await edit('2026-12'));
  const dialog = screen.getByRole('dialog');
  expect(dialog).toHaveTextContent('Nome não enviado');
  fireEvent.click(within(dialog).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() =>
    expect(mocks.save).toHaveBeenCalledWith(
      expect.objectContaining({
        id,
        version: 1,
        reason: 'Motivo ainda não enviado',
        payload: expect.objectContaining({ name: 'Nome não enviado' }),
      }),
    ),
  );
});

test('pai de ativação preserva motivo e alvo; rebase explícito e sucesso permitem novo ciclo', async () => {
  mocks.active
    .mockResolvedValueOnce(conflict)
    .mockResolvedValueOnce(success(3))
    .mockResolvedValueOnce(success(4));
  const { rerender } = render(await detail());
  fireEvent.change(screen.getByLabelText('Motivo da ativação ou pausa'), {
    target: { value: 'Pausa não enviada' },
  });
  mocks.rule = { ...original, active: false, version: 2 };
  rerender(await detail('a'));
  expect(screen.getByLabelText('Motivo da ativação ou pausa')).toHaveValue('Pausa não enviada');
  fireEvent.click(screen.getByRole('button', { name: 'Desligar regra' }));
  await waitFor(() => expect(mocks.active).toHaveBeenCalledTimes(1));
  expect(mocks.active.mock.calls[0][0]).toMatchObject({
    id,
    active: false,
    version: 1,
    reason: 'Pausa não enviada',
  });
  expect(await screen.findByRole('alert')).toHaveTextContent('outra sessão');
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar base sem perder edição' }));
  expect(screen.getByLabelText('Motivo da ativação ou pausa')).toHaveValue('Pausa não enviada');
  expect(screen.getByLabelText('Motivo da ativação ou pausa')).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'Ativar regra' }));
  await waitFor(() => expect(mocks.active).toHaveBeenCalledTimes(2));
  expect(mocks.active.mock.calls[1][0]).toMatchObject({ id, active: true, version: 2 });
  await waitFor(() => expect(screen.getByLabelText('Motivo da ativação ou pausa')).toHaveValue(''));
  expect(screen.getByRole('status')).toHaveTextContent('Regra ativada');
  mocks.rule = { ...original, active: true, version: 3 };
  rerender(await detail());
  expect(screen.getByRole('status')).toHaveTextContent('Regra ativada');
  fireEvent.change(screen.getByLabelText('Motivo da ativação ou pausa'), {
    target: { value: 'Pausa não enviada' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Desligar regra' }));
  await waitFor(() => expect(mocks.active).toHaveBeenCalledTimes(3));
  expect(mocks.active.mock.calls[2][0]).toMatchObject({ id, active: false, version: 3 });
  expect(new Set(mocks.active.mock.calls.map(([request]) => request.key)).size).toBe(3);
});

test('criação conserva contexto no refresh da origem e reinicia ao trocar a identidade da origem', async () => {
  const create = (lancamento: string, periodo: string) =>
    NewRule({ searchParams: Promise.resolve({ lancamento, periodo }) });
  const { rerender } = render(await create(source, '2026-11'));
  draft();
  fireEvent.change(screen.getByLabelText('Tipo econômico da regra'), {
    target: { value: 'INCOME' },
  });
  fireEvent.click(screen.getByLabelText('Mesma contraparte identificada no lançamento de origem'));
  mocks.sourceEligible = false;
  rerender(await create(source, '2026-12'));
  expect(screen.getByLabelText('Nome da regra')).toHaveValue('Nome não enviado');
  fireEvent.click(within(await review()).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(1));
  expect(mocks.save.mock.calls[0][0].payload.criteria.counterpartyTransactionId).toBe(source);
  mocks.sourceEligible = true;
  rerender(await create(otherSource, '2026-12'));
  expect(screen.getByLabelText('Nome da regra')).toHaveValue('');
  expect(screen.getByLabelText('Motivo da regra')).toHaveValue('');
});

test('conflito de ativação sem nova prop aguarda a base; falha de rede preserva motivo e chave', async () => {
  mocks.active
    .mockResolvedValueOnce(conflict)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(success(3));
  const { rerender } = render(await detail());
  fireEvent.change(screen.getByLabelText('Motivo da ativação ou pausa'), {
    target: { value: 'Motivo preservado' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Desligar regra' }));
  await screen.findByRole('alert');
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar base sem perder edição' }));
  expect(screen.getByRole('button', { name: 'Desligar regra' })).toBeDisabled();
  expect(screen.getByLabelText('Motivo da ativação ou pausa')).toHaveValue('Motivo preservado');
  mocks.rule = { ...original, version: 2 };
  rerender(await detail());
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar base sem perder edição' }));
  fireEvent.click(screen.getByRole('button', { name: 'Desligar regra' }));
  await waitFor(() =>
    expect(screen.getByRole('alert')).toHaveTextContent('Resultado não confirmado'),
  );
  expect(screen.getByLabelText('Motivo da ativação ou pausa')).toHaveValue('Motivo preservado');
  fireEvent.click(screen.getByRole('button', { name: 'Desligar regra' }));
  await waitFor(() => expect(mocks.active).toHaveBeenCalledTimes(3));
  expect(mocks.active.mock.calls[2][0]).toEqual(mocks.active.mock.calls[1][0]);
});

test('edição em conflito aguarda prop recente sem adotar novamente a base antiga', async () => {
  mocks.save.mockResolvedValueOnce(conflict).mockResolvedValueOnce(success(3));
  const { rerender } = render(await edit());
  draft();
  fireEvent.click(within(await review()).getByRole('button', { name: 'Confirmar' }));
  await within(screen.getByRole('dialog')).findByRole('alert');
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancelar' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Revisar regra' })).toHaveFocus());
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar base sem perder edição' }));
  expect(screen.getByText(/Atualizando a base disponível/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Revisar regra' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByText('Recarregue a base e revise a edição antes de confirmar.')).toBeVisible();
  expect(mocks.save).toHaveBeenCalledTimes(1);
  mocks.rule = { ...original, version: 2 };
  rerender(await edit());
  fireEvent.click(screen.getByRole('button', { name: 'Recarregar base sem perder edição' }));
  expect(screen.getByLabelText('Nome da regra')).toHaveValue('Nome não enviado');
  fireEvent.click(within(await review()).getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledTimes(2));
  expect(mocks.save.mock.calls[1][0].version).toBe(2);
});
