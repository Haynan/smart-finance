// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { ConnectionStatus } from '@/app/app/configuracoes/conexoes/connection-status';

afterEach(() => {
  cleanup();
});
const connection = {
  status: 'ACTIVE' as const,
  provider_status: 'UPDATED',
  consent_expires_at: null,
  last_attempt_at: '2026-11-10T00:00:00Z',
  last_success_at: '2026-11-08T00:00:00Z',
  last_error_code: null,
  failure_kind: null,
};
const now = Date.parse('2026-11-10T12:00:00Z');

test('vencimento local e mesmo erro da integração mostram um único aviso de suspensão e renovação', () => {
  const { rerender } = render(
    <ConnectionStatus
      compact
      now={now}
      connection={{
        ...connection,
        last_success_at: null,
        consent_expires_at: '2020-01-01T00:00:00Z',
        last_error_code: 'CONSENT_EXPIRED',
        failure_kind: 'BLOCKED',
      }}
    />,
  );
  expect(screen.getAllByText(/Autorização vencida/)).toHaveLength(1);
  expect(screen.getByRole('status')).toHaveTextContent(
    'A leitura fica suspensa; renove no Dashboard oficial',
  );
  rerender(
    <ConnectionStatus
      compact
      now={now}
      connection={{
        ...connection,
        last_success_at: null,
        last_error_code: 'CONSENT_EXPIRED',
        failure_kind: 'BLOCKED',
      }}
    />,
  );
  expect(screen.getByRole('status')).toHaveTextContent(
    'Autorização vencida. Renove no Dashboard oficial',
  );
});

test('autorização vencida não oculta outro erro real da integração', () => {
  render(
    <ConnectionStatus
      compact
      now={now}
      connection={{
        ...connection,
        last_success_at: null,
        consent_expires_at: '2020-01-01T00:00:00Z',
        last_error_code: 'PROVIDER_UNAVAILABLE',
        failure_kind: 'TRANSIENT',
      }}
    />,
  );
  expect(screen.getByText(/A leitura fica suspensa/)).toBeVisible();
  expect(screen.getByText(/Falha temporária. A integração está indisponível/)).toBeVisible();
});
test('US-04-05: avisa atraso local, consentimento próximo e preservação sem afirmar saldo zero', () => {
  render(
    <ConnectionStatus
      now={now}
      connection={{ ...connection, consent_expires_at: '2026-11-15T00:00:00Z' }}
    />,
  );
  expect(screen.getByText(/mais de 24 horas/)).toBeVisible();
  expect(screen.getByText(/próximos sete dias/)).toBeVisible();
  expect(screen.getByText(/critérios locais de aviso/)).toBeVisible();
  expect(screen.getByText(/não são instantâneos/)).toBeVisible();
});
test('US-04-05 / CT-20: vencimento, pausa e quota deixam histórico disponível', () => {
  render(
    <ConnectionStatus
      now={now}
      connection={{
        ...connection,
        status: 'PAUSED',
        consent_expires_at: '2020-01-01T00:00:00Z',
        last_error_code: 'QUOTA_BLOCKED',
        failure_kind: 'BLOCKED',
      }}
    />,
  );
  expect(screen.getByText(/Autorização vencida/)).toBeVisible();
  expect(screen.getByText(/pausa no aplicativo não revoga/)).toBeVisible();
  expect(screen.getByText(/orçamento local de chamadas/)).toBeVisible();
  expect(screen.getByText(/saldo e o histórico foram preservados/)).toBeVisible();
});
test('US-04-05: falha transitória e ausência de sucesso são explícitas sem ecoar texto externo', () => {
  render(
    <ConnectionStatus
      now={now}
      connection={{
        ...connection,
        provider_status: '<script>segredo</script>',
        last_success_at: null,
        last_error_code: '<script>segredo</script>',
        failure_kind: 'TRANSIENT',
      }}
    />,
  );
  expect(screen.getByText('Nenhuma importação concluída')).toBeVisible();
  expect(screen.getByText(/Falha temporária/)).toBeVisible();
  expect(screen.queryByText(/segredo/)).not.toBeInTheDocument();
});

test('US-04-05: limites locais são sete dias inclusivos e atraso somente acima de 24 horas', () => {
  const recent = {
    ...connection,
    last_success_at: new Date(now - 86400000).toISOString(),
    consent_expires_at: new Date(now + 7 * 86400000).toISOString(),
  };
  const { rerender } = render(<ConnectionStatus now={now} connection={recent} />);
  expect(screen.getByText(/próximos sete dias/)).toBeVisible();
  expect(screen.queryByText(/mais de 24 horas/)).not.toBeInTheDocument();
  rerender(
    <ConnectionStatus
      now={now}
      connection={{ ...recent, consent_expires_at: new Date(now + 7 * 86400000 + 1).toISOString() }}
    />,
  );
  expect(screen.queryByText(/próximos sete dias/)).not.toBeInTheDocument();
});
