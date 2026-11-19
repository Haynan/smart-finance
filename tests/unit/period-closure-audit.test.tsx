// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, expect, it, vi } from 'vitest';
import { PeriodClosureAudit } from '@/app/app/configuracoes/historico/[eventId]/period-closure-audit';
import { HiddenValues } from '@/components/privacy';
import type { Database } from '@/server/db/database.types';

const event = '11111111-1111-4111-8111-111111111111';
const original = '22222222-2222-4222-8222-222222222222';
const accepted = {
  period: '2044-03-01',
  version: 1,
  accepted: ['UNCLASSIFIED', 'INCOME'],
  openCount: 0,
  openCents: '0',
};

afterEach(cleanup);

it('rastreia o lançamento aceito na versão fechada com paginação e privacidade', async () => {
  const rpc = vi.fn().mockResolvedValue({
    error: null,
    data: {
      ok: true,
      data: {
        page: 2,
        pageSize: 20,
        total: 21,
        rows: [{ id: original, version: 2, target: 'TRANSACTION', cents: null, dueDate: null }],
      },
      version: 1,
      correlationId: event,
    },
  });
  render(
    <HiddenValues value>
      {await PeriodClosureAudit({
        action: 'period.close',
        after: accepted,
        client: { rpc } as unknown as SupabaseClient<Database>,
        eventId: event,
        reverses: null,
        search: { excecao: 'UNCLASSIFIED', pagina: '2', ocultar: '1' },
      })}
    </HiddenValues>,
  );
  expect(rpc).toHaveBeenCalledWith('list_period_closure_exceptions', {
    p_period: '2044-03-01',
    p_version: 1,
    p_kind: 'UNCLASSIFIED',
    p_page: 2,
  });
  expect(screen.getByRole('link', { name: /Abrir lançamento/ })).toHaveAttribute(
    'href',
    `/app/lancamentos/${original}?periodo=2044-03&ocultar=1`,
  );
  expect(screen.getByText('Versão 2')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Página anterior' })).toHaveAttribute(
    'href',
    `/app/configuracoes/historico/${event}?periodo=2044-03&ocultar=1&excecao=UNCLASSIFIED&pagina=1`,
  );
});

it('só consulta grupos de exceção aceitos na versão exibida', async () => {
  const rpc = vi.fn();
  render(
    await PeriodClosureAudit({
      action: 'period.close',
      after: accepted,
      client: { rpc } as unknown as SupabaseClient<Database>,
      eventId: event,
      reverses: null,
      search: { excecao: 'DIFFERENCES' },
    }),
  );
  expect(rpc).not.toHaveBeenCalled();
  expect(screen.getByRole('link', { name: 'Rastrear movimentos sem classificação' })).toBeVisible();
  expect(screen.queryByRole('link', { name: 'Rastrear renda sem confirmação' })).toBeNull();
});
