import { FormPanel } from '@/components/form-panel';
import { ConnectionCollection } from './connection-collection';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { env } from '@/lib/env/server';
import { connectionRecordSchema, connectionModeLabels as modeLabels } from '@/domain/connections';
import { PrivateLink as Link } from '@/components/private-link';
import { CollectionState } from '@/components/collection-state';
import { ConnectionForm, AliasForm } from './connection-forms';
import { ReconnectionForm } from './reconnection-form';
import { ConnectionStatus } from './connection-status';
import { ConnectionStateForm } from './connection-state-form';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';

export default async function Connections() {
  const { client, membership } = await privatePage();
  const [catalog, context, connections, refs] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    client.from('connection_context').select('*').single(),
    client
      .from('bank_connections_read')
      .select('*', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .order('created_at')
      .order('id'),
    client
      .from('external_account_refs_read')
      .select('*', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .is('valid_until', null)
      .order('created_at'),
  ]);
  const parsed = z.array(connectionRecordSchema).safeParse(connections.data);
  const slot = z.enum(['A', 'B']).safeParse(context.data?.slot);
  if (
    !catalog ||
    context.error ||
    !slot.success ||
    !context.data?.member_id ||
    connections.error ||
    refs.error ||
    !parsed.success ||
    connections.count !== parsed.data.length ||
    refs.count !== refs.data?.length
  )
    return (
      <section>
        <PageHeader title="Conexões bancárias" />
        <CollectionState state="error" />
        <Button
          asChild
          variant="outline"
          size="icon"
          aria-label="Tentar novamente"
          title="Tentar novamente"
        >
          <Link href="/app/configuracoes/conexoes">
            <Icon name="refresh" />
          </Link>
        </Button>
      </section>
    );
  const configured =
    env.PLUGGY_MODE === 'mock' ||
    !!(env[`PLUGGY_${slot.data}_CLIENT_ID`] && env[`PLUGGY_${slot.data}_CLIENT_SECRET`]);
  const accounts = catalog.accounts
    .filter(
      (account) =>
        account.type !== 'CASH' &&
        (account.ownership === 'JOINT' || account.ownerId === context.data.member_id),
    )
    .map(({ id, name, type }) => ({ id, name, type }));
  const previousAliases = refs.data.flatMap((ref) => {
    const old = parsed.data.find(
      (old) =>
        old.id === ref.connection_id &&
        old.owner_id === context.data.member_id &&
        old.mode === env.PLUGGY_MODE,
    );
    return old && ref.id && ref.version && ref.external_account_id
      ? [
          {
            id: ref.id,
            version: ref.version,
            accountName:
              catalog.accounts.find((account) => account.id === ref.account_id)?.name ??
              'Conta indisponível',
            externalAccountId: ref.external_account_id,
            itemId: old.item_id,
          },
        ]
      : [];
  });
  const now = new Date().getTime();
  return (
    <section className="stack">
      <PageHeader
        title="Conexões bancárias"
        description={<>{modeLabels[env.PLUGGY_MODE]} · Seu espaço de conexão.</>}
      />
      <ContentPanel title="Conexões cadastradas" flush>
        <div className="collection-toolbar">
          <p>
            Uso familiar de dados pessoais:{' '}
            {context.data.pluggy_family_status === 'APPROVED'
              ? 'confirmação administrativa registrada'
              : context.data.pluggy_family_status === 'DECLINED'
                ? 'não autorizado'
                : 'ainda não confirmado'}
            . Somente dados sintéticos nesta fase.
          </p>
          <FormPanel className="form-panel" title="Nova conexão">
            <ConnectionForm slot={slot.data} mode={env.PLUGGY_MODE} configured={configured} />
          </FormPanel>
        </div>
        <ConnectionCollection
          rows={parsed.data.map((connection) => ({
            id: connection.id,
            name: connection.connector_name ?? 'Nome da integração não informado',
            owner: `${catalog.members.find((member) => member.id === connection.owner_id)?.name ?? 'Integrante indisponível'} · espaço ${connection.slot}`,
            mode: modeLabels[connection.mode],
            status: connection.status,
            lastSuccess: connection.last_success_at,
            statusDetails: <ConnectionStatus connection={connection} now={now} compact />,
          }))}
        />
      </ContentPanel>
      <FormPanel className="disclosure" title="Gerenciar conexões e correspondências">
        {parsed.data.length === 0 ? (
          <CollectionState state="empty" />
        ) : (
          <ul className="purchase-components">
            {parsed.data.map((connection) => (
              <li key={connection.id} data-testid={`connection-${connection.id}`}>
                <h3>{connection.connector_name ?? 'Nome da integração não informado'}</h3>
                <Button
                  asChild
                  variant="ghost"
                  size="icon"
                  aria-label="Histórico importado"
                  title="Histórico importado"
                >
                  <Link href={`/app/configuracoes/conexoes/${connection.id}`}>
                    <Icon name="arrow-right" />
                  </Link>
                </Button>
                <dl className="purchase-totals">
                  <div>
                    <dt>Titular</dt>
                    <dd>
                      {catalog.members.find((member) => member.id === connection.owner_id)?.name ??
                        'Integrante indisponível'}{' '}
                      · espaço {connection.slot}
                    </dd>
                  </div>
                  <div>
                    <dt>Origem</dt>
                    <dd>{modeLabels[connection.mode]}</dd>
                  </div>
                </dl>
                <ConnectionStatus connection={connection} now={now} />
                <FormPanel className="disclosure" title="Identificadores e correspondências">
                  <p>
                    Identificador: <code className="break-all">{connection.item_id}</code>.
                  </p>
                  {connection.owner_id === context.data.member_id &&
                    connection.mode === env.PLUGGY_MODE &&
                    connection.status !== 'ARCHIVED' && (
                      <ConnectionStateForm
                        connectionId={connection.id}
                        version={connection.version}
                        status={connection.status}
                        configured={configured}
                      />
                    )}
                  <h4>Correspondências atuais</h4>
                  {refs.data?.filter((ref) => ref.connection_id === connection.id).length === 0 ? (
                    <p>Nenhuma conta vinculada.</p>
                  ) : (
                    <ul>
                      {refs.data
                        ?.filter((ref) => ref.connection_id === connection.id)
                        .map((ref) => (
                          <li key={ref.id}>
                            {catalog.accounts.find((account) => account.id === ref.account_id)
                              ?.name ?? 'Conta indisponível'}{' '}
                            · referência{' '}
                            <code className="break-all">{ref.external_account_id}</code>
                          </li>
                        ))}
                    </ul>
                  )}
                </FormPanel>
                {connection.owner_id === context.data.member_id &&
                  connection.mode === env.PLUGGY_MODE &&
                  connection.status === 'ACTIVE' &&
                  configured && (
                    <>
                      <AliasForm connectionId={connection.id} accounts={accounts} />
                      {previousAliases.length > 0 && (
                        <ReconnectionForm
                          connectionId={connection.id}
                          version={connection.version}
                          aliases={previousAliases}
                        />
                      )}
                    </>
                  )}
              </li>
            ))}
          </ul>
        )}
      </FormPanel>
      <nav aria-label="Navegação de conexões" className="flex flex-wrap gap-4">
        <Link className="action-link" href="/app/contas">
          Contas e cartões
        </Link>
        <Button
          asChild
          variant="outline"
          size="icon"
          aria-label="Voltar às configurações"
          title="Voltar às configurações"
        >
          <Link href="/app/configuracoes">
            <Icon name="arrow-left" />
          </Link>
        </Button>
      </nav>
    </section>
  );
}
