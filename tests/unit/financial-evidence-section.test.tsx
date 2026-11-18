// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '@/server/db/database.types';
import { HiddenValues } from '@/components/privacy';
import { FinancialEvidenceSection } from '@/components/financial-evidence/financial-evidence-section';

vi.mock('server-only', () => ({}));
vi.mock('@/components/financial-evidence/financial-evidence-panel', () => ({
  FinancialEvidencePanel: () => <p>Comprovantes sintéticos</p>,
}));

it('US-08-04: navega para além do centésimo comprovante com o contexto do detalhe', async () => {
  const target = { kind: 'OBLIGATION' as const, id: '11111111-1111-4111-8111-111111111111' };
  const rpc = vi.fn().mockResolvedValue({
    error: null,
    data: {
      ok: true,
      data: { rows: [], page: 6, pageSize: 20, total: 102 },
      version: 1,
      correlationId: target.id,
    },
  });
  const section = await FinancialEvidenceSection({
    client: { rpc } as unknown as SupabaseClient<Database>,
    target,
    pathname: '/app/compromissos/' + target.id,
    query: 'periodo=2058-02&ocultar=1',
    page: 6,
  });
  render(<HiddenValues.Provider value>{section}</HiddenValues.Provider>);
  expect(rpc).toHaveBeenCalledWith('list_financial_evidence', {
    p_target_kind: 'OBLIGATION',
    p_target_id: target.id,
    p_page: 6,
  });
  expect(screen.getByText('Página 6 de 6')).toBeVisible();
  expect(screen.getByRole('link', { name: 'Página anterior' })).toHaveAttribute(
    'href',
    '/app/compromissos/' + target.id + '?periodo=2058-02&ocultar=1&comprovantesPagina=5',
  );
  expect(screen.queryByRole('link', { name: 'Próxima página' })).toBeNull();
});
