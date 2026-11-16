'use server';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { env } from '@/lib/env/server';
import { createServiceClient } from '@/server/db/service';
import { createPluggyClient, PluggyError } from '@/server/pluggy/client';
import { createPluggyBudget } from '@/server/pluggy/budget';
import {
  connectionFormFields,
  connectionStateFields,
  connectionStateResultSchema,
  aliasFields,
  reconnectFields,
  assertConnectionOwner,
  assertFamilyEligibility,
  verifyConnection,
  assertProductReady,
  connectionRecordSchema,
  accountChoiceSchema,
  type AccountChoice,
  type CredentialSlot,
} from '@/domain/connections';
import { parseResult, commandLog, type CommandResult } from '@/server/commands/result';
import { importBatchSchema, importCountsSchema, type ImportPageResult } from '@/domain/imports';
import { normalizeAccount, normalizeBill, normalizeTransaction } from '@/domain/provider-data';
import { fingerprintCounterparties } from '@/server/pluggy/counterparty';

const created = z.object({ id: z.uuid() });
const envelope = { key: z.uuid(), version: z.literal(0) };
const contextSchema = z.object({
  member_id: z.uuid(),
  slot: z.enum(['A', 'B']),
  pluggy_family_status: z.enum(['UNVERIFIED', 'APPROVED', 'DECLINED']),
  has_other_personal_owner: z.boolean(),
});

function failure(error: unknown): Extract<CommandResult<never>, { ok: false }> {
  const parsed = z
    .enum([
      'AUTH_REQUIRED',
      'MFA_REQUIRED',
      'FORBIDDEN',
      'CONSENT_EXPIRED',
      'AUTHORIZATION_REQUIRED',
      'VERSION_CONFLICT',
    ])
    .safeParse(error instanceof Error ? error.message : null);
  const code =
    error instanceof PluggyError
      ? error.code
      : parsed.success
        ? parsed.data
        : 'PROVIDER_UNAVAILABLE';
  const messages: Partial<Record<typeof code, string>> = {
    CONSENT_EXPIRED:
      'Autorização vencida. Renove no Dashboard oficial; o histórico foi preservado.',
    AUTHORIZATION_REQUIRED:
      'Confira a autorização no Dashboard oficial. Seu histórico foi preservado.',
    CREDENTIALS_REQUIRED: 'A configuração privada da integração precisa ser revisada.',
    QUOTA_BLOCKED:
      'O orçamento local de chamadas está bloqueado. Confira a configuração ou aguarde a próxima janela.',
    RATE_LIMITED: 'A integração limitou as chamadas. Aguarde a próxima tentativa.',
    PROVIDER_REJECTED: 'A integração recusou a consulta. Confira a conexão no Dashboard oficial.',
    VERSION_CONFLICT: 'A conexão mudou. Atualize a página antes de tentar novamente.',
  };
  return {
    ok: false,
    code,
    message:
      messages[code] ??
      (code === 'PROVIDER_UNAVAILABLE'
        ? 'Não foi possível validar a conexão. Seus dados foram preservados.'
        : 'Configuração indisponível para este titular ou sessão.'),
    correlationId: crypto.randomUUID(),
    ...(error instanceof PluggyError && error.retryAfterSeconds !== null
      ? { retryAfterSeconds: error.retryAfterSeconds }
      : {}),
  };
}
async function connectionAccess(slot?: CredentialSlot) {
  const session = await requireAccess();
  const response = await session.client.from('connection_context').select('*').single();
  if (response.error || !response.data) throw new Error('FORBIDDEN');
  const context = contextSchema.parse(response.data);
  assertConnectionOwner(session.membership, slot ?? context.slot);
  assertFamilyEligibility(
    env.PLUGGY_MODE,
    context.pluggy_family_status,
    context.has_other_personal_owner,
  );
  return { ...session, context };
}
async function ownedConnection(id: string, access?: Awaited<ReturnType<typeof connectionAccess>>) {
  const session = access ?? (await connectionAccess());
  const response = await session.client
    .from('bank_connections_read')
    .select('*')
    .eq('household_id', session.membership.household_id)
    .eq('owner_id', session.context.member_id)
    .eq('id', id)
    .single();
  if (response.error || !response.data) throw new Error('FORBIDDEN');
  const connection = connectionRecordSchema.parse(response.data);
  if (
    connection.mode !== env.PLUGGY_MODE ||
    connection.slot !== session.context.slot ||
    connection.owner_id !== session.context.member_id ||
    connection.household_id !== session.membership.household_id
  )
    throw new Error('FORBIDDEN');
  return { ...session, connection };
}
async function connectionAccounts(
  id: string,
  access?: Awaited<ReturnType<typeof connectionAccess>>,
) {
  const session = await ownedConnection(id, access);
  const { connection } = session;
  if (connection.status !== 'ACTIVE') throw new Error('FORBIDDEN');
  const api = createPluggyClient(
    session.context.slot,
    env,
    createPluggyBudget(session.context.slot, env),
  );
  const item = await api.getItem(connection.item_id);
  assertProductReady(item, 'accounts');
  const connector = await api.getConnector(item.connector.id);
  const verified = verifyConnection(env.PLUGGY_MODE, connection.item_id, item, connector);
  if (verified.connectorId !== connection.connector_id) throw new Error('PROVIDER_UNAVAILABLE');
  const accounts = await api.listAccounts(connection.item_id);
  const choices = accounts.map((account) => {
    if (account.type === 'CREDIT' && account.subtype !== 'CREDIT_CARD')
      throw new Error('PROVIDER_UNAVAILABLE');
    return accountChoiceSchema.parse({
      id: account.id,
      name: account.name,
      type: account.type === 'BANK' ? 'BANK' : 'CREDIT_CARD',
      currency: account.currencyCode,
    });
  });
  return { ...session, connection, choices, accounts, api, item };
}

export async function registerConnection(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = connectionFormFields.extend(envelope).safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise o identificador da conexão e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const session = await connectionAccess(parsed.data.slot);
      const api = createPluggyClient(
        parsed.data.slot,
        env,
        createPluggyBudget(parsed.data.slot, env),
      );
      const item = await api.getItem(parsed.data.itemId);
      const connector = await api.getConnector(item.connector.id);
      const verified = verifyConnection(env.PLUGGY_MODE, parsed.data.itemId, item, connector);
      const response = await createServiceClient().rpc('register_bank_connection', {
        p_actor_user_id: session.membership.user_id,
        p_session_aal: session.claims.aal ?? '',
        p_payload: {
          ...verified,
          slot: parsed.data.slot,
          mode: env.PLUGGY_MODE,
          isSandbox: connector.isSandbox,
        },
        p_version: parsed.data.version,
        p_key: parsed.data.key,
        p_reason: parsed.data.reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'connection.register')));
  return result;
}

export async function availableAccounts(input: unknown): Promise<CommandResult<AccountChoice[]>> {
  const parsed = z.uuid().safeParse(input);
  let result: CommandResult<AccountChoice[]>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Selecione uma conexão válida.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const { connection, choices } = await connectionAccounts(parsed.data);
      result = {
        ok: true,
        data: choices,
        version: connection.version,
        correlationId: crypto.randomUUID(),
      };
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'connection.accounts')));
  return result;
}

export async function linkAccount(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = aliasFields.extend(envelope).safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a correspondência e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const session = await connectionAccounts(parsed.data.connectionId);
      const external = session.choices.find(
        (account) => account.id === parsed.data.externalAccountId,
      );
      if (!external) throw new Error('FORBIDDEN');
      const response = await createServiceClient().rpc('link_external_account', {
        p_actor_user_id: session.membership.user_id,
        p_session_aal: session.claims.aal ?? '',
        p_payload: {
          connectionId: session.connection.id,
          accountId: parsed.data.accountId,
          externalAccountId: external.id,
          itemId: session.connection.item_id,
          type: external.type,
          currency: external.currency,
        },
        p_version: parsed.data.version,
        p_key: parsed.data.key,
        p_reason: parsed.data.reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'connection.alias')));
  return result;
}

export async function reconnectAccount(input: unknown): Promise<CommandResult<{ id: string }>> {
  const parsed = reconnectFields
    .extend({ key: z.uuid(), version: z.number().int().positive() })
    .safeParse(input);
  let result: CommandResult<{ id: string }>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a correspondência anterior, a nova conta e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const access = await connectionAccess();
      const previous = await access.client
        .from('external_account_refs_read')
        .select('*')
        .eq('household_id', access.membership.household_id)
        .eq('id', parsed.data.oldAliasId)
        .single();
      if (previous.error || !previous.data?.connection_id) throw new Error('FORBIDDEN');
      const oldConnection = await access.client
        .from('bank_connections_read')
        .select('*')
        .eq('household_id', access.membership.household_id)
        .eq('id', previous.data.connection_id)
        .single();
      const old = connectionRecordSchema.safeParse(oldConnection.data);
      if (
        oldConnection.error ||
        !old.success ||
        old.data.owner_id !== access.context.member_id ||
        old.data.mode !== env.PLUGGY_MODE ||
        old.data.slot !== access.context.slot
      )
        throw new Error('FORBIDDEN');
      const session = await connectionAccounts(parsed.data.connectionId, access);
      const external = session.choices.find(
        (account) => account.id === parsed.data.externalAccountId,
      );
      if (!external) throw new Error('FORBIDDEN');
      const response = await createServiceClient().rpc('reconnect_external_account', {
        p_actor_user_id: session.membership.user_id,
        p_session_aal: session.claims.aal ?? '',
        p_payload: {
          oldAliasId: parsed.data.oldAliasId,
          oldAliasVersion: parsed.data.oldAliasVersion,
          connectionId: session.connection.id,
          externalAccountId: external.id,
          itemId: session.connection.item_id,
          connectorId: session.connection.connector_id,
          isSandbox: session.connection.mode !== 'personal',
          mode: session.connection.mode,
          type: external.type,
          currency: external.currency,
        },
        p_version: parsed.data.version,
        p_key: parsed.data.key,
        p_reason: parsed.data.reason,
      });
      result = parseResult(response.error ? null : response.data, created);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'connection.reconnect')));
  return result;
}

const stateEnvelope = { key: z.uuid(), version: z.number().int().positive() };
type ConnectionStateResult = z.output<typeof connectionStateResultSchema>;

export async function pauseConnection(
  input: unknown,
): Promise<CommandResult<ConnectionStateResult>> {
  const parsed = connectionStateFields.extend(stateEnvelope).safeParse(input);
  let result: CommandResult<ConnectionStateResult>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a conexão e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const session = await ownedConnection(parsed.data.connectionId);
      const response = await createServiceClient().rpc('pause_bank_connection', {
        p_actor_user_id: session.membership.user_id,
        p_session_aal: session.claims.aal ?? '',
        p_connection_id: session.connection.id,
        p_version: parsed.data.version,
        p_key: parsed.data.key,
        p_reason: parsed.data.reason,
      });
      result = parseResult(response.error ? null : response.data, connectionStateResultSchema);
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'connection.pause')));
  return result;
}

export async function refreshConnection(
  input: unknown,
): Promise<CommandResult<ConnectionStateResult>> {
  const parsed = connectionStateFields
    .extend({ ...stateEnvelope, resume: z.boolean() })
    .safeParse(input);
  let result: CommandResult<ConnectionStateResult>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a conexão e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const values = parsed.data;
      const session = await ownedConnection(values.connectionId);
      const cached = await createServiceClient().rpc('read_cached_connection_refresh', {
        p_actor_user_id: session.membership.user_id,
        p_session_aal: session.claims.aal ?? '',
        p_connection_id: session.connection.id,
        p_version: values.version,
        p_key: values.key,
        p_reason: values.reason,
        p_resume: values.resume,
      });
      if (cached.error) throw new Error('PROVIDER_UNAVAILABLE');
      if (cached.data !== null) {
        result = parseResult(cached.data, connectionStateResultSchema);
        console.info(
          JSON.stringify(
            commandLog(result, values.resume ? 'connection.resume' : 'connection.verify'),
          ),
        );
        return result;
      }
      if (session.connection.status === 'ARCHIVED') throw new Error('FORBIDDEN');
      if (session.connection.version !== values.version) throw new Error('VERSION_CONFLICT');
      const { connection } = session;
      let payload: Record<string, string | number | boolean | null>;
      try {
        const api = createPluggyClient(
          session.context.slot,
          env,
          createPluggyBudget(session.context.slot, env),
        );
        const item = await api.getItem(connection.item_id);
        const connector = await api.getConnector(item.connector.id);
        const verified = verifyConnection(env.PLUGGY_MODE, connection.item_id, item, connector);
        if (verified.connectorId !== connection.connector_id)
          throw new Error('PROVIDER_UNAVAILABLE');
        let accountsUpdated = false;
        try {
          assertProductReady(item, 'accounts');
          accountsUpdated = true;
        } catch {
          /* A observação registra o impedimento sem autorizar a retomada. */
        }
        payload = {
          connectionId: connection.id,
          slot: connection.slot,
          mode: connection.mode,
          itemId: verified.itemId,
          connectorId: verified.connectorId,
          isSandbox: connector.isSandbox,
          status: verified.status,
          consentExpiresAt: verified.consentExpiresAt,
          executionStatus: item.executionStatus,
          accountsUpdated,
        };
      } catch (error) {
        if (error instanceof Error && error.message === 'FORBIDDEN') throw error;
        payload = {
          connectionId: connection.id,
          errorCode: failure(error).code,
          ...(error instanceof PluggyError && error.retryAfterSeconds !== null
            ? { retryAfterSeconds: error.retryAfterSeconds }
            : {}),
        };
      }
      const response = await createServiceClient().rpc('refresh_bank_connection', {
        p_actor_user_id: session.membership.user_id,
        p_session_aal: session.claims.aal ?? '',
        p_payload: payload,
        p_version: values.version,
        p_key: values.key,
        p_reason: values.reason,
        p_resume: values.resume,
      });
      result = parseResult(response.error ? null : response.data, connectionStateResultSchema);
    } catch (error) {
      result = failure(error);
    }
  console.info(
    JSON.stringify(
      commandLog(
        result,
        parsed.success && parsed.data.resume ? 'connection.resume' : 'connection.verify',
      ),
    ),
  );
  return result;
}

export async function importBatch(input: unknown): Promise<CommandResult<ImportPageResult>> {
  const parsed = importBatchSchema.safeParse(input);
  let result: CommandResult<ImportPageResult>;
  if (!parsed.success)
    result = {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise a conta, o intervalo e o motivo.',
      correlationId: crypto.randomUUID(),
    };
  else
    try {
      const values = parsed.data;
      const session = await connectionAccounts(values.connectionId);
      assertProductReady(
        session.item,
        values.product === 'TRANSACTIONS' ? 'transactions' : 'creditCards',
      );
      const response = await session.client
        .from('external_account_refs_read')
        .select('*')
        .eq('household_id', session.membership.household_id)
        .eq('connection_id', session.connection.id)
        .eq('id', values.aliasId)
        .is('valid_until', null)
        .single();
      const alias = response.data;
      if (response.error || !alias?.id || !alias.version || !alias.external_account_id)
        throw new Error('FORBIDDEN');
      const account = session.accounts.find((account) => account.id === alias.external_account_id);
      if (!account || (values.product === 'BILLS' && account.type !== 'CREDIT'))
        throw new Error('FORBIDDEN');
      const page =
        values.product === 'TRANSACTIONS'
          ? await session.api.listTransactions(account.id, {
              after: values.after ?? undefined,
              from: values.from,
              to: values.to,
            })
          : await session.api.listBills(account.id, values.page);
      const service = createServiceClient();
      const fingerprints =
        values.product === 'TRANSACTIONS'
          ? await fingerprintCounterparties(service, session.connection.id, page.results)
          : [];
      const transactions =
        values.product === 'TRANSACTIONS'
          ? page.results.map((entry, index) =>
              normalizeTransaction(entry, account, fingerprints[index]),
            )
          : [];
      const bills =
        values.product === 'BILLS' ? page.results.map((entry) => normalizeBill(entry)) : [];
      const written = await service.rpc('import_connection_batch', {
        p_actor_user_id: session.membership.user_id,
        p_session_aal: session.claims.aal ?? '',
        p_payload: {
          connectionId: session.connection.id,
          aliasId: alias.id,
          aliasVersion: alias.version,
          mode: session.connection.mode,
          itemId: session.connection.item_id,
          connectorId: session.connection.connector_id,
          isSandbox: session.connection.mode !== 'personal',
          account: normalizeAccount(account),
          transactions,
          bills,
        },
        p_version: values.version,
        p_key: values.key,
        p_reason: values.reason,
      });
      const stored = parseResult(written.error ? null : written.data, importCountsSchema);
      result = stored.ok
        ? {
            ...stored,
            data: {
              ...stored.data,
              page: values.page,
              nextPage:
                'nextAfter' in page
                  ? page.nextAfter === null
                    ? null
                    : values.page + 1
                  : page.nextPage,
              nextAfter: 'nextAfter' in page ? page.nextAfter : null,
              total: 'total' in page ? page.total : null,
            },
          }
        : stored;
    } catch (error) {
      result = failure(error);
    }
  console.info(JSON.stringify(commandLog(result, 'connection.import')));
  return result;
}
