// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import OperationsPage from '@/app/app/configuracoes/operacao/page';
import SettingsPage from '@/app/app/configuracoes/page';
import { confirmOperationalPlan } from '@/app/app/configuracoes/operacao/actions';
import { capacityLevel } from '@/domain/operations';

const { rpc, from, role, refresh } = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  role: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock('@/server/auth/access', () => ({
  privatePage: async () => ({
    client: { rpc, from },
    membership: { household_id: correlationId, role: role() },
  }),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh }),
  redirect: (href: string) => {
    throw new Error(`REDIRECT:${href}`);
  },
}));
vi.mock('@/app/app/configuracoes/operacao/actions', () => ({ confirmOperationalPlan: vi.fn() }));

const jobId = '11111111-1111-4111-8111-111111111111';
const connectionId = '22222222-2222-4222-8222-222222222222';
const correlationId = '33333333-3333-4333-8333-333333333333';
const time = '2047-04-01T09:00:00Z';
const reason = 'Conferi a modalidade no painel sintético';
const job = {
  id: jobId,
  connectionId,
  slot: 'A',
  state: 'BLOCKED',
  updatedAt: time,
  nextAttemptAt: null,
  lastProgressAt: null,
  lastCompletedAt: null,
  errorCode: 'QUOTA_BLOCKED',
};
const data = {
  jobs: {
    page: 1,
    total: 23,
    counts: { PENDING: 18, RUNNING: 2, RETRY: 2, BLOCKED: 1, COMPLETE: 0 },
    rows: [job],
  },
  connections: {
    total: 1,
    rows: [
      {
        id: connectionId,
        slot: 'A',
        mode: 'mock',
        status: 'ACTIVE',
        providerStatus: 'OUTDATED',
        consentExpiresAt: null,
        lastSuccessAt: null,
        errorCode: null,
      },
    ],
  },
  plans: ['VERCEL', 'SUPABASE', 'PLUGGY', 'GITHUB'].map((platform) => ({
    platform,
    confirmed: false,
    confirmedAt: null,
    version: 0,
  })),
  usage: {
    databaseBytes: null,
    attachmentBytes: 896532480,
    attachmentStoredBytes: 800000000,
    attachmentLimitBytes: 943718400,
    importRows: 42500,
    importLimitRows: 50000,
  },
  cron: { state: 'INTERRUPTED', startedAt: time, finishedAt: null, lastSuccessAt: null },
};

function success<T>(data: T, version = 1) {
  return { ok: true as const, data, version, correlationId };
}

async function show(params: Record<string, string> = {}) {
  render(
    await OperationsPage({ searchParams: Promise.resolve({ periodo: '2047-04', ...params }) }),
  );
}

beforeEach(() => {
  role.mockReturnValue('owner');
  rpc.mockResolvedValue({ data: success(data), error: null });
  const audit = {
    select: () => audit,
    eq: () => audit,
    order: () => audit,
    range: () => Promise.resolve({ data: [], count: 0, error: null }),
  };
  from.mockReturnValue(audit);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

test('nega acesso de integrante sem consultar a situação técnica', async () => {
  role.mockReturnValue('member');
  await expect(show()).rejects.toThrow('REDIRECT:/app/configuracoes?periodo=2047-04');
  expect(rpc).not.toHaveBeenCalled();
});

test('oferece atalho apenas a proprietário e preserva o contexto de navegação', async () => {
  const settings = () =>
    SettingsPage({ searchParams: Promise.resolve({ periodo: '2047-04', perspectiva: 'b' }) });
  render(await settings());
  expect(screen.getByRole('link', { name: 'Operação' })).toHaveAttribute(
    'href',
    '/app/configuracoes/operacao?periodo=2047-04&perspectiva=b',
  );
  cleanup();
  role.mockReturnValue('member');
  render(await settings());
  expect(screen.queryByRole('link', { name: 'Operação' })).not.toBeInTheDocument();
});

test('separa janela configurada de execução interrompida e pagina jobs com contagens da fila inteira', async () => {
  await show();
  const routine = within(screen.getByRole('region', { name: 'Rotina diária' }));
  expect(routine.getByText('Execução interrompida')).toBeInTheDocument();
  expect(routine.getByText(/06h.*Fortaleza/)).toBeInTheDocument();
  expect(routine.getByText('Nenhuma execução concluída com sucesso')).toBeInTheDocument();
  const jobs = within(screen.getByRole('region', { name: 'Sincronizações' }));
  expect(jobs.getByText('Pendentes').nextElementSibling).toHaveTextContent('18');
  expect(jobs.getByText(/limite local de chamadas/i)).toBeInTheDocument();
  expect(jobs.getByRole('link', { name: 'Próxima página' })).toHaveAttribute(
    'href',
    '/app/configuracoes/operacao?periodo=2047-04&pagina=2',
  );
  expect(jobs.getByRole('link', { name: 'Ver conexão A' })).toHaveAttribute(
    'href',
    `/app/configuracoes/conexoes/${connectionId}?periodo=2047-04`,
  );
  expect(rpc).toHaveBeenCalledWith('read_operational_status', { p_page: 1 });
});

test('exibe capacidade medida e indica conferência externa das métricas indisponíveis', async () => {
  await show();
  const capacity = within(screen.getByRole('region', { name: 'Capacidade' }));
  expect(capacity.getByText('Crítico · 95%')).toBeInTheDocument();
  expect(capacity.getByText('Alerta · 85%')).toBeInTheDocument();
  expect(capacity.getByText('Linhas de importação no mês corrente')).toBeInTheDocument();
  expect(capacity.getByText('Banco de dados').nextElementSibling).toHaveTextContent(
    'Medição indisponível',
  );
  expect(capacity.getByText(/CPU, egress e cobranças/)).toBeInTheDocument();
  expect(capacity.queryByText(/R\$|0 bytes/)).not.toBeInTheDocument();
});

test.each([
  [699, 'Dentro do limite'],
  [700, 'Atenção'],
  [849, 'Atenção'],
  [850, 'Alerta'],
  [949, 'Alerta'],
  [950, 'Crítico'],
  [999, 'Crítico'],
  [1000, 'Limite atingido'],
])('classifica %s de 1.000 unidades no nível %s', (used, label) => {
  expect(capacityLevel(used, 1000).label).toBe(label);
});

test('exige situação manual e justificativa e registra conferência versionada em foco', async () => {
  vi.mocked(confirmOperationalPlan).mockResolvedValue(
    success({ platform: 'SUPABASE', confirmed: true, confirmedAt: time }),
  );
  await show();
  fireEvent.click(screen.getByText('Conferir plano de Supabase'));
  const choice = screen.getByLabelText('Situação do plano de Supabase');
  const trigger = screen.getByRole('button', { name: 'Revisar conferência de Supabase' });
  expect(choice).toHaveValue('');
  fireEvent.click(trigger);
  expect(choice).toHaveFocus();
  expect(confirmOperationalPlan).not.toHaveBeenCalled();
  fireEvent.change(choice, { target: { value: 'confirmed' } });
  fireEvent.change(screen.getByLabelText('Justificativa da conferência de Supabase'), {
    target: { value: reason },
  });
  fireEvent.click(trigger);
  const modal = within(
    await screen.findByRole('dialog', { name: 'Registrar conferência de Supabase' }),
  );
  expect(modal.getByRole('heading')).toHaveFocus();
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByText('Conferência manual registrada.')).toHaveFocus());
  expect(confirmOperationalPlan).toHaveBeenCalledWith(
    expect.objectContaining({ platform: 'SUPABASE', confirmed: true, version: 0, reason }),
  );
  expect(refresh).toHaveBeenCalledOnce();
});

test('repete a revisão negativa da versão vigente sem criar outra decisão após falha de rede', async () => {
  rpc.mockResolvedValue({
    data: success({
      ...data,
      plans: data.plans.map((plan) =>
        plan.platform === 'SUPABASE'
          ? { ...plan, confirmed: true, confirmedAt: time, version: 2 }
          : plan,
      ),
    }),
    error: null,
  });
  const writer = vi.mocked(confirmOperationalPlan);
  writer
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(
      success({ platform: 'SUPABASE', confirmed: false, confirmedAt: null }, 3),
    );
  await show();
  fireEvent.click(screen.getByText('Conferir plano de Supabase'));
  fireEvent.change(screen.getByLabelText('Situação do plano de Supabase'), {
    target: { value: 'unconfirmed' },
  });
  fireEvent.change(screen.getByLabelText('Justificativa da conferência de Supabase'), {
    target: { value: reason },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Revisar conferência de Supabase' }));
  const modal = within(
    await screen.findByRole('dialog', { name: 'Registrar conferência de Supabase' }),
  );
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  expect(await modal.findByRole('alert')).toHaveTextContent('Resultado não confirmado.');
  fireEvent.click(modal.getByRole('button', { name: 'Confirmar' }));
  await waitFor(() => expect(screen.getByText('Conferência manual registrada.')).toHaveFocus());
  expect(writer).toHaveBeenCalledWith(
    expect.objectContaining({ platform: 'SUPABASE', confirmed: false, version: 2, reason }),
  );
  expect(writer.mock.calls[1]).toEqual(writer.mock.calls[0]);
});
