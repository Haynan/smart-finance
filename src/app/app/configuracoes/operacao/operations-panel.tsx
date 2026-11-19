import { CollectionState } from '@/components/collection-state';
import { ContentPanel } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { capacityLevel, operationalPageSize, type OperationalStatus } from '@/domain/operations';
import vercel from '../../../../../vercel.json';
import { PlanReview } from './plan-review';

const localTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: TIME_ZONE,
});
const cronStates = {
  NEVER: 'Nenhuma execução registrada',
  RUNNING: 'Execução em andamento',
  INTERRUPTED: 'Execução interrompida',
  PARTIAL: 'Execução parcial',
  SUCCEEDED: 'Execução concluída',
  OVERDUE: 'Rotina sem sucesso recente',
} as const;
const jobStates = {
  PENDING: ['Pendentes', 'Pendente'],
  RUNNING: ['Em andamento', 'Em andamento'],
  RETRY: ['Aguardando nova tentativa', 'Aguardando nova tentativa'],
  BLOCKED: ['Bloqueadas', 'Bloqueada'],
  COMPLETE: ['Concluídas', 'Concluída'],
} as const;
const providerStates = {
  UPDATED: 'Dados disponíveis na integração',
  UPDATING: 'Atualizando na integração',
  WAITING_USER_INPUT: 'Ação necessária no painel do provedor',
  LOGIN_ERROR: 'Autorização a revisar',
  OUTDATED: 'Dados desatualizados',
} as const;
const modes = { mock: 'Simulada', sandbox: 'Sandbox', personal: 'Pessoal' } as const;
const errorMessages = {
  PROVIDER_UNAVAILABLE: 'Falha temporária na integração. Consulte a conexão antes de retomar.',
  RATE_LIMITED: 'O provedor limitou as chamadas. Aguarde a próxima tentativa permitida.',
  QUOTA_BLOCKED:
    'O limite local de chamadas bloqueou a busca. Confira a configuração ou aguarde a próxima janela.',
  CREDENTIALS_REQUIRED: 'Confira a configuração privada da integração.',
  CONSENT_EXPIRED: 'Autorização vencida. Renove no painel oficial e confirme a conexão.',
  FORBIDDEN: 'Acesso à conexão indisponível. Confira a autorização do titular.',
  MAPPING_REQUIRED: 'Confira a correspondência das contas na conexão.',
  AUTHORIZATION_REQUIRED: 'O titular precisa autorizar a busca nesta conexão.',
  VALIDATION_ERROR: 'Confira a configuração da conexão antes de retomar.',
  VERSION_CONFLICT: 'A sincronização mudou. Consulte a situação atual da conexão.',
  PROVIDER_REJECTED: 'A integração recusou a consulta. Confira a conexão no painel oficial.',
  RETRY_EXHAUSTED: 'Tentativas sem progresso. Confira a conexão antes de retomar.',
} satisfies Record<NonNullable<OperationalStatus['jobs']['rows'][number]['errorCode']>, string>;

export function operationsHref(shell: string, page: number) {
  const query = new URLSearchParams(shell);
  if (page > 1) query.set('pagina', String(page));
  return `/app/configuracoes/operacao${query.size ? `?${query}` : ''}`;
}

function windowTime() {
  const schedule = vercel.crons.find(({ path }) => path === '/api/cron/daily')?.schedule;
  const daily = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(schedule ?? '');
  if (!daily) return 'Janela da rotina indisponível.';
  const utc = new Date();
  utc.setUTCHours(Number(daily[2]), Number(daily[1]), 0, 0);
  const civil = new Intl.DateTimeFormat('pt-BR', {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: TIME_ZONE,
  }).formatToParts(utc);
  const hour = civil.find(({ type }) => type === 'hour')?.value;
  const minute = civil.find(({ type }) => type === 'minute')?.value;
  return `Janela diária nominal · ${hour}h${minute === '00' ? '' : minute} (Fortaleza)`;
}

function Moment({ value, empty = 'Não registrado' }: { value: string | null; empty?: string }) {
  return value ? <time dateTime={value}>{localTime.format(new Date(value))}</time> : empty;
}

function Routine({ cron }: { cron: OperationalStatus['cron'] }) {
  return (
    <ContentPanel title="Rotina diária">
      <div className="stack">
        <p className="status">{cronStates[cron.state]}</p>
        <p>{windowTime()}</p>
        <dl className="summary-grid">
          <div>
            <dt>Início observado</dt>
            <dd>
              <Moment value={cron.startedAt} />
            </dd>
          </div>
          <div>
            <dt>Fim observado</dt>
            <dd>
              <Moment value={cron.finishedAt} />
            </dd>
          </div>
          <div>
            <dt>Último sucesso</dt>
            <dd>
              <Moment value={cron.lastSuccessAt} empty="Nenhuma execução concluída com sucesso" />
            </dd>
          </div>
        </dl>
        {['NEVER', 'INTERRUPTED', 'PARTIAL', 'OVERDUE'].includes(cron.state) && (
          <p>
            Confira a rotina no painel da Vercel. As buscas pendentes podem ser retomadas pela
            conexão.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Acompanhe as execuções observadas. O início pode variar dentro da janela.
        </p>
      </div>
    </ContentPanel>
  );
}

function bytes(value: string | number) {
  const size = BigInt(value);
  if (size < 1024n) return `${size.toLocaleString('pt-BR')} bytes`;
  const [unit, name] =
    size >= 1_048_576n ? ([1_048_576n, 'MiB'] as const) : ([1024n, 'KiB'] as const);
  const rounded = (size * 10n + unit / 2n) / unit;
  const fraction = rounded % 10n;
  return `${(rounded / 10n).toLocaleString('pt-BR')}${fraction ? `,${fraction}` : ''} ${name}`;
}

function Capacity({ usage, shell }: { usage: OperationalStatus['usage']; shell: string }) {
  const attachments = capacityLevel(usage.attachmentBytes, usage.attachmentLimitBytes);
  const imports = capacityLevel(usage.importRows, usage.importLimitRows);
  return (
    <ContentPanel title="Capacidade">
      <div className="stack">
        <dl className="summary-grid">
          <div>
            <dt>Banco de dados</dt>
            <dd>
              {usage.databaseBytes === null ? 'Medição indisponível' : bytes(usage.databaseBytes)}
            </dd>
          </div>
          <div>
            <dt>Espaço comprometido por anexos</dt>
            <dd>
              {bytes(usage.attachmentBytes)} de {bytes(usage.attachmentLimitBytes)}
            </dd>
            <dd className="status">
              {attachments.label} · {attachments.percent}%
            </dd>
          </div>
          <div>
            <dt>Anexos armazenados e verificados</dt>
            <dd>{bytes(usage.attachmentStoredBytes)}</dd>
          </div>
          <div>
            <dt>Linhas de importação no mês corrente</dt>
            <dd>
              {usage.importRows.toLocaleString('pt-BR')} de{' '}
              {usage.importLimitRows.toLocaleString('pt-BR')}
            </dd>
            <dd className="status">
              {imports.label} · {imports.percent}%
            </dd>
          </div>
        </dl>
        {usage.attachmentBytes >= usage.attachmentLimitBytes && (
          <p role="status">
            Limite local de anexos atingido. Novos envios ficam suspensos enquanto a capacidade
            estiver ocupada.
          </p>
        )}
        {usage.importRows >= usage.importLimitRows && (
          <p role="status">
            Limite local de importação atingido. Consulte os lotes registrados e aguarde o próximo
            mês para iniciar outra importação.
          </p>
        )}
        <PrivateLink className="action-link" href={`/app/importacoes${shell ? `?${shell}` : ''}`}>
          Consultar importações
        </PrivateLink>
        <p className="text-sm text-muted-foreground">
          Alertas internos aos 70%, 85% e 95% dos limites locais.
        </p>
        <p>Confira CPU, egress e cobranças nos painéis administrativos dos provedores.</p>
      </div>
    </ContentPanel>
  );
}

function Jobs({ jobs, shell }: { jobs: OperationalStatus['jobs']; shell: string }) {
  const last = Math.max(1, Math.ceil(jobs.total / operationalPageSize));
  return (
    <ContentPanel title="Sincronizações">
      <div className="stack">
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {Object.entries(jobs.counts).map(([state, count]) => (
            <div key={state}>
              <dt>{jobStates[state as keyof typeof jobStates][0]}</dt>
              <dd className="font-semibold">{count.toLocaleString('pt-BR')}</dd>
            </div>
          ))}
        </dl>
        {jobs.rows.length === 0 ? (
          <p>Nenhuma sincronização registrada.</p>
        ) : (
          <ul className="purchase-list">
            {jobs.rows.map((job) => (
              <li key={job.id} className="stack">
                <h3>
                  Conexão {job.slot} · {jobStates[job.state][1]}
                </h3>
                <p>
                  Atualizado em <Moment value={job.updatedAt} />
                </p>
                {job.errorCode && <p>{errorMessages[job.errorCode]}</p>}
                {job.state === 'BLOCKED' && !job.errorCode && (
                  <p>Consulte a situação da conexão antes de retomar.</p>
                )}
                {job.nextAttemptAt && (
                  <p>
                    Próxima tentativa permitida · <Moment value={job.nextAttemptAt} />
                  </p>
                )}
                {job.lastProgressAt && (
                  <p>
                    Último progresso · <Moment value={job.lastProgressAt} />
                  </p>
                )}
                {job.lastCompletedAt && (
                  <p>
                    Última conclusão · <Moment value={job.lastCompletedAt} />
                  </p>
                )}
                <PrivateLink
                  className="action-link"
                  href={`/app/configuracoes/conexoes/${job.connectionId}${shell ? `?${shell}` : ''}`}
                >
                  Ver conexão {job.slot}
                </PrivateLink>
              </li>
            ))}
          </ul>
        )}
        {last > 1 && (
          <nav aria-label="Paginação · Sincronizações" className="pagination">
            {jobs.page > 1 && (
              <Button asChild variant="outline" size="icon" aria-label="Página anterior">
                <PrivateLink href={operationsHref(shell, jobs.page - 1)}>
                  <Icon name="arrow-left" />
                </PrivateLink>
              </Button>
            )}
            <span>
              Página {jobs.page} de {last}
            </span>
            {jobs.page < last && (
              <Button asChild variant="outline" size="icon" aria-label="Próxima página">
                <PrivateLink href={operationsHref(shell, jobs.page + 1)}>
                  <Icon name="arrow-right" />
                </PrivateLink>
              </Button>
            )}
          </nav>
        )}
      </div>
    </ContentPanel>
  );
}

function Connections({
  connections,
  shell,
}: {
  connections: OperationalStatus['connections'];
  shell: string;
}) {
  return (
    <ContentPanel
      title="Conexões"
      actions={
        <PrivateLink
          className="action-link"
          href={`/app/configuracoes/conexoes${shell ? `?${shell}` : ''}`}
        >
          Gerenciar conexões
        </PrivateLink>
      }
    >
      <div className="stack">
        {connections.total > connections.rows.length && (
          <p>
            {connections.rows.length} de {connections.total} conexões exibidas.
          </p>
        )}
        {connections.rows.length === 0 ? (
          <CollectionState state="empty" />
        ) : (
          <ul className="purchase-list">
            {connections.rows.map((connection) => (
              <li key={connection.id} className="stack">
                <h3>
                  Conexão {connection.slot} · {modes[connection.mode]}
                </h3>
                <p>
                  {connection.status === 'ACTIVE' ? 'Ativa' : 'Pausada'} ·{' '}
                  {connection.providerStatus
                    ? providerStates[connection.providerStatus]
                    : 'Situação da integração indisponível'}
                </p>
                <p>
                  Última importação ·{' '}
                  <Moment value={connection.lastSuccessAt} empty="Nenhuma importação concluída" />
                </p>
                {connection.consentExpiresAt && (
                  <p>
                    Validade da autorização · <Moment value={connection.consentExpiresAt} />
                  </p>
                )}
                {connection.errorCode && <p>{errorMessages[connection.errorCode]}</p>}
                <PrivateLink
                  className="action-link"
                  href={`/app/configuracoes/conexoes/${connection.id}${shell ? `?${shell}` : ''}`}
                >
                  Ver conexão {connection.slot}
                </PrivateLink>
              </li>
            ))}
          </ul>
        )}
      </div>
    </ContentPanel>
  );
}

export function OperationsPanel({ data, shell }: { data: OperationalStatus; shell: string }) {
  return (
    <>
      <Routine cron={data.cron} />
      <Capacity usage={data.usage} shell={shell} />
      <Jobs jobs={data.jobs} shell={shell} />
      <Connections connections={data.connections} shell={shell} />
      <ContentPanel
        title="Planos gratuitos"
        description="Registre a conferência manual nos painéis dos provedores."
        actions={
          <PrivateLink
            className="action-link"
            href={`/app/configuracoes?tipo=operation.plan${shell ? `&${shell}` : ''}`}
          >
            Ver histórico de conferências
          </PrivateLink>
        }
      >
        <div className="summary-grid">
          {data.plans.map((plan) => (
            <PlanReview key={plan.platform} plan={plan} />
          ))}
        </div>
      </ContentPanel>
    </>
  );
}
