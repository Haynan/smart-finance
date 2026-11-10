import 'server-only';
import type { PostgrestSingleResponse } from '@supabase/supabase-js';
import { env } from '@/lib/env/server';
import { createServiceClient } from '@/server/db/service';
import type { Json } from '@/server/db/database.types';
import { parseResult, type CommandResult } from '@/server/commands/result';
import { syncContextSchema, type SyncContext } from '@/domain/sync';
import { verifyConnection, assertProductReady, itemSchema } from '@/domain/connections';
import { normalizeAccount, normalizeBill, normalizeTransaction } from '@/domain/provider-data';
import { createPluggyClient, PluggyError } from './client';
import { createPluggyBudget, PluggyBudgetYield } from './budget';
import { fingerprintCounterparties } from './counterparty';

export async function runSyncSlice(jobId?: string) {
  const deadline = Date.now() + 240000;
  const db = createServiceClient();
  let batches = 0;
  let claims = 0;
  while (batches < 20 && claims < 20 && Date.now() < deadline - 45000) {
    claims += 1;
    const claimed = await db
      .rpc('claim_sync_job', { p_mode: env.PLUGGY_MODE, p_job_id: jobId })
      .abortSignal(AbortSignal.timeout(5000));
    const result = parseResult(claimed.error ? null : claimed.data, syncContextSchema.nullable());
    if (!result.ok || !result.data) return { batches, finished: result.ok };
    let current: SyncContext | null = result.data;
    const visited = new Set<string>();
    try {
      if (current.connection.mode !== env.PLUGGY_MODE) throw new Error('AUTHORIZATION_REQUIRED');
      const slot = current.connection.slot;
      if (
        env.PLUGGY_MODE !== 'mock' &&
        (!env[`PLUGGY_${slot}_CLIENT_ID`] || !env[`PLUGGY_${slot}_CLIENT_SECRET`])
      )
        throw new Error('CREDENTIALS_REQUIRED');
      const api = createPluggyClient(
        slot,
        env,
        createPluggyBudget(slot, env, db, () =>
          current && Date.now() <= deadline - 30000
            ? { jobId: current.id, leaseToken: current.leaseToken, version: current.version }
            : null,
        ),
      );
      const item = itemSchema.parse(await api.getItem(current.connection.itemId));
      const connector = await api.getConnector(item.connector.id);
      const proof = verifyConnection(env.PLUGGY_MODE, current.connection.itemId, item, connector);
      if (proof.connectorId !== current.connection.connectorId)
        throw new Error('AUTHORIZATION_REQUIRED');
      let accountsUpdated = false;
      let accountsError: unknown;
      try {
        assertProductReady(item, 'accounts');
        accountsUpdated = true;
      } catch (error) {
        accountsError = error;
      }
      const observedResponse: PostgrestSingleResponse<Json> = await db
        .rpc('observe_sync_connection', {
          p_job_id: current.id,
          p_lease_token: current.leaseToken,
          p_version: current.version,
          p_proof: {
            connectionId: current.connection.id,
            slot,
            mode: current.connection.mode,
            itemId: proof.itemId,
            connectorId: proof.connectorId,
            isSandbox: connector.isSandbox,
            status: proof.status,
            consentExpiresAt: proof.consentExpiresAt,
            executionStatus: item.executionStatus,
            accountsUpdated,
          },
        })
        .abortSignal(AbortSignal.timeout(5000));
      const observed = parseResult(
        observedResponse.error ? null : observedResponse.data,
        syncContextSchema,
      );
      if (!observed.ok) throw new Error(observed.code);
      current = observed.data;
      if (accountsError) throw accountsError;
      const accounts = await api.listAccounts(current.connection.itemId);
      while (current && batches < 20 && Date.now() < deadline - 45000) {
        const task: SyncContext['task'] = current.task;
        const cursorKey = `${task.id}:${JSON.stringify(task.cursor)}`;
        if (visited.has(cursorKey)) throw new Error('PROVIDER_UNAVAILABLE');
        visited.add(cursorKey);
        const account = accounts.find((account) => account.id === task.externalAccountId);
        if (
          !account ||
          account.itemId !== current.connection.itemId ||
          (account.type === 'BANK' ? 'BANK' : 'CREDIT_CARD') !== task.type ||
          account.currencyCode !== task.currency
        )
          throw new Error('MAPPING_REQUIRED');
        assertProductReady(item, task.kind === 'BILLS' ? 'creditCards' : 'transactions');
        let transactions: ReturnType<typeof normalizeTransaction>[] = [];
        let bills: ReturnType<typeof normalizeBill>[] = [];
        let nextCursor: { after: string } | { page: number } | null;
        if (task.kind === 'BILLS' && 'page' in task.cursor) {
          const page = await api.listBills(account.id, task.cursor.page);
          bills = page.results.map(normalizeBill);
          nextCursor = page.nextPage === null ? null : { page: page.nextPage };
        } else if ('after' in task.cursor) {
          const page = await api.listTransactions(account.id, {
            ...(task.cursor.after ? { after: task.cursor.after } : {}),
            ...(task.kind === 'WINDOW' && task.from && task.to
              ? { from: task.from, to: task.to }
              : {}),
            ...(task.kind === 'CREATED_SINCE' && task.createdAtFrom
              ? { createdAtFrom: task.createdAtFrom }
              : {}),
            ...(task.ids.length ? { ids: task.ids } : {}),
          });
          const fingerprints = await fingerprintCounterparties(
            db,
            current.connection.id,
            page.results,
          );
          transactions = page.results.map((entry, index) =>
            normalizeTransaction(entry, account, fingerprints[index]),
          );
          nextCursor = page.nextAfter === null ? null : { after: page.nextAfter };
        } else throw new Error('PROVIDER_UNAVAILABLE');
        const written: PostgrestSingleResponse<Json> = await db
          .rpc('commit_sync_batch', {
            p_job_id: current.id,
            p_lease_token: current.leaseToken,
            p_version: current.version,
            p_task_id: task.id,
            p_payload: {
              connectionId: current.connection.id,
              aliasId: task.aliasId,
              aliasVersion: task.aliasVersion,
              mode: current.connection.mode,
              itemId: current.connection.itemId,
              connectorId: current.connection.connectorId,
              isSandbox: connector.isSandbox,
              account: normalizeAccount(account),
              transactions,
              bills,
            },
            p_next_cursor: nextCursor,
            p_done: nextCursor === null,
            p_key: crypto.randomUUID(),
          })
          .abortSignal(AbortSignal.timeout(5000));
        const committed: CommandResult<SyncContext | null> = parseResult(
          written.error ? null : written.data,
          syncContextSchema.nullable(),
        );
        if (!committed.ok) return { batches, finished: false };
        batches += 1;
        current = committed.data;
      }
      if (current)
        await db
          .rpc('release_sync_job', {
            p_job_id: current.id,
            p_lease_token: current.leaseToken,
            p_version: current.version,
            p_error_code: undefined,
            p_retry_after_seconds: undefined,
          })
          .abortSignal(AbortSignal.timeout(5000));
      if (jobId || current) return { batches, finished: current === null };
    } catch (error) {
      if (error instanceof Error && ['LEASE_LOST', 'VERSION_CONFLICT'].includes(error.message))
        return { batches, finished: false };
      const yielded = error instanceof PluggyBudgetYield;
      if (current) {
        const code = yielded
          ? undefined
          : error instanceof PluggyError
            ? error.code
            : error instanceof Error &&
                [
                  'CONSENT_EXPIRED',
                  'CREDENTIALS_REQUIRED',
                  'AUTHORIZATION_REQUIRED',
                  'MAPPING_REQUIRED',
                  'FORBIDDEN',
                ].includes(error.message)
              ? error.message
              : 'PROVIDER_UNAVAILABLE';
        await db
          .rpc('release_sync_job', {
            p_job_id: current.id,
            p_lease_token: current.leaseToken,
            p_version: current.version,
            p_error_code: code,
            p_retry_after_seconds:
              error instanceof PluggyError ? (error.retryAfterSeconds ?? undefined) : undefined,
          })
          .abortSignal(AbortSignal.timeout(5000));
      }
      if (
        jobId ||
        yielded ||
        (error instanceof PluggyError && ['RATE_LIMITED', 'QUOTA_BLOCKED'].includes(error.code))
      )
        return { batches, finished: false };
    }
  }
  return { batches, finished: false };
}
