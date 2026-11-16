import type { z } from 'zod';
import type { connectionRecordSchema } from '@/domain/connections';

const providerLabels: Record<string, string> = {
  UPDATED: 'Dados disponíveis na integração',
  UPDATING: 'Atualizando na integração',
  WAITING_USER_INPUT: 'Ação necessária no Dashboard',
  LOGIN_ERROR: 'Autorização a revisar',
  OUTDATED: 'Dados desatualizados',
};
const errors: Record<string, string> = {
  CONSENT_EXPIRED: 'Autorização vencida. Renove no Dashboard oficial e verifique a autorização.',
  AUTHORIZATION_REQUIRED: 'A autorização precisa de ação do titular no Dashboard oficial.',
  CREDENTIALS_REQUIRED: 'A configuração privada da integração precisa ser revisada.',
  QUOTA_BLOCKED:
    'O orçamento local de chamadas está bloqueado. Confira a configuração ou aguarde a próxima janela.',
  PROVIDER_REJECTED: 'A integração recusou a consulta. Confira a conexão no Dashboard oficial.',
  RATE_LIMITED: 'A integração limitou as chamadas. Aguarde a próxima tentativa permitida.',
  PROVIDER_UNAVAILABLE: 'A integração está indisponível. Aguarde uma nova tentativa.',
};
const instant = (value: string | null) =>
  value
    ? new Intl.DateTimeFormat('pt-BR', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: 'America/Fortaleza',
      }).format(new Date(value))
    : 'Não informada';
type Connection = Pick<
  z.infer<typeof connectionRecordSchema>,
  | 'status'
  | 'provider_status'
  | 'consent_expires_at'
  | 'last_attempt_at'
  | 'last_success_at'
  | 'last_error_code'
  | 'failure_kind'
>;

export function ConnectionStatus({
  connection,
  now,
  compact = false,
}: {
  connection: Connection;
  now: number;
  compact?: boolean;
}) {
  const expires = connection.consent_expires_at ? Date.parse(connection.consent_expires_at) : null;
  const expired = expires !== null && expires <= now;
  const expiresSoon = expires !== null && !expired && expires - now <= 7 * 86400000;
  const delayed =
    connection.last_success_at !== null && now - Date.parse(connection.last_success_at) > 86400000;
  return (
    <div className="stack">
      {compact && (
        <p className="status">
          {providerLabels[connection.provider_status] ?? 'Situação não reconhecida'}
        </p>
      )}
      {!compact && (
        <dl className="purchase-totals summary-grid">
          <div>
            <dt>Situação no aplicativo</dt>
            <dd>
              {{ ACTIVE: 'Ativa', PAUSED: 'Pausada', ARCHIVED: 'Arquivada' }[connection.status]}
            </dd>
          </div>
          <div>
            <dt>Situação na integração</dt>
            <dd>{providerLabels[connection.provider_status] ?? 'Situação não reconhecida'}</dd>
          </div>
          <div>
            <dt>Última tentativa</dt>
            <dd>{instant(connection.last_attempt_at)} (Fortaleza)</dd>
          </div>
          <div>
            <dt>Última importação concluída</dt>
            <dd>
              {connection.last_success_at
                ? `${instant(connection.last_success_at)} (Fortaleza)`
                : 'Nenhuma importação concluída'}
            </dd>
          </div>
          <div>
            <dt>Validade informada da autorização</dt>
            <dd>{instant(connection.consent_expires_at)}</dd>
          </div>
        </dl>
      )}
      {!compact && (
        <p>
          Os dados não são instantâneos. O saldo e o histórico foram preservados durante pausas e
          falhas.
        </p>
      )}
      {connection.status === 'PAUSED' && (
        <p>
          A pausa no aplicativo não revoga a autorização externa. O histórico continua disponível.
        </p>
      )}
      {expired && (
        <p role="status">
          Autorização vencida. A leitura fica suspensa; renove no Dashboard oficial e verifique a
          autorização.
        </p>
      )}
      {expiresSoon && (
        <p role="status">
          A autorização vence nos próximos sete dias. Confira a renovação no Dashboard oficial.
        </p>
      )}
      {delayed && (
        <p role="status">
          A última importação concluída ocorreu há mais de 24 horas. Dados ausentes não comprovam
          atraso de pagamento.
        </p>
      )}
      {(expiresSoon || delayed) && (
        <p>
          Sete dias para renovação e 24 horas sem importação são critérios locais de aviso, não
          garantias de atualização do banco.
        </p>
      )}
      {connection.last_error_code &&
        !(expired && connection.last_error_code === 'CONSENT_EXPIRED') && (
          <p role="status">
            {connection.failure_kind === 'TRANSIENT' ? 'Falha temporária. ' : 'Ação necessária. '}
            {errors[connection.last_error_code] ??
              'Não foi possível concluir a última tentativa. Confira a conexão.'}
          </p>
        )}
    </div>
  );
}
