'use server';
import { z } from 'zod';
import { requireAccess } from '@/server/auth/access';
import { env } from '@/lib/env/server';
import { createServiceClient } from '@/server/db/service';
import { createPluggyClient } from '@/server/pluggy/client';
import {
  connectionFormFields,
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
    .enum(['AUTH_REQUIRED', 'MFA_REQUIRED', 'FORBIDDEN', 'CONSENT_EXPIRED'])
    .safeParse(error instanceof Error ? error.message : null);
  const code = parsed.success ? parsed.data : 'PROVIDER_UNAVAILABLE';
  return {
    ok: false,
    code,
    message:
      code === 'PROVIDER_UNAVAILABLE'
        ? 'Não foi possível validar a conexão. Seus dados foram preservados.'
        : code === 'CONSENT_EXPIRED'
          ? 'Autorização vencida. Renove no Dashboard oficial; o histórico foi preservado.'
          : 'Configuração indisponível para este titular ou sessão.',
    correlationId: crypto.randomUUID(),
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
async function connectionAccounts(
  id: string,
  access?: Awaited<ReturnType<typeof connectionAccess>>,
) {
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
  if (connection.status !== 'ACTIVE' || connection.mode !== env.PLUGGY_MODE)
    throw new Error('FORBIDDEN');
  const api = createPluggyClient(session.context.slot, env);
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
      const api = createPluggyClient(parsed.data.slot, env);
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
      const transactions =
        values.product === 'TRANSACTIONS'
          ? page.results.map((entry) => normalizeTransaction(entry, account))
          : [];
      const bills =
        values.product === 'BILLS' ? page.results.map((entry) => normalizeBill(entry)) : [];
      const written = await createServiceClient().rpc('import_connection_batch', {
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
