import 'server-only';
import { z } from 'zod';
import {
  connectorSchema,
  itemSchema,
  mockConnectionItems,
  type CredentialSlot,
} from '@/domain/connections';
import type { readEnv } from '@/lib/env/schema';
import { civilDate } from '@/domain/dates/civil';
import {
  providerAccountSchema,
  providerBillSchema,
  providerTransactionSchema,
} from '@/domain/provider-data';

const base = 'https://api.pluggy.ai';
const authSchema = z.object({ apiKey: z.string().min(1) });
const accountSchema = providerAccountSchema;
const accountsSchema = z.object({
  page: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  results: z.array(accountSchema),
});
const pageNumber = z.number().int().min(1).max(100000);
const transactionCursor = z
  .object({ page: pageNumber, from: civilDate.optional(), to: civilDate.optional() })
  .refine((value) => !value.from || !value.to || value.from <= value.to);
const moneyKeys = new Set([
  'amount',
  'balance',
  'totalAmount',
  'amountInAccountCurrency',
  'minimumPaymentAmount',
  'availableCreditLimit',
  'creditLimit',
]);
export class PluggyRateLimitError extends Error {
  constructor(readonly retryAfterSeconds: number | null) {
    super('PROVIDER_UNAVAILABLE');
  }
}
function retryAfter(raw: string | null) {
  if (raw === null || raw.length > 100) return null;
  const seconds = /^\d+$/.test(raw)
    ? Number(raw)
    : Math.ceil((Date.parse(raw) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds >= 0 ? seconds : null;
}

export function createPluggyClient(slot: CredentialSlot, config: ReturnType<typeof readEnv>) {
  const mock = config.PLUGGY_MODE === 'mock';
  const mockItemId = mockConnectionItems[slot];
  let key: string | null = null;
  let expiresAt = 0;

  async function send(path: string, init: RequestInit = {}) {
    try {
      return await fetch(`${base}${path}`, {
        ...init,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new Error('PROVIDER_UNAVAILABLE');
    }
  }
  async function decode<T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> {
    if (response.status === 429)
      throw new PluggyRateLimitError(retryAfter(response.headers.get('Retry-After')));
    if (!response.ok) throw new Error('PROVIDER_UNAVAILABLE');
    try {
      // Node 24 preserva o token decimal antes da conversão imprecisa de JSON para Number.
      const data: unknown = JSON.parse(
        await response.text(),
        (name: string, value: unknown, context?: { source?: string }) => {
          if (typeof value !== 'number' || !moneyKeys.has(name)) return value;
          if (!context?.source) throw new Error('PROVIDER_UNAVAILABLE');
          return context.source;
        },
      );
      return schema.parse(data);
    } catch {
      throw new Error('PROVIDER_UNAVAILABLE');
    }
  }
  async function authenticate() {
    if (mock) return;
    const clientId = config[`PLUGGY_${slot}_CLIENT_ID`];
    const clientSecret = config[`PLUGGY_${slot}_CLIENT_SECRET`];
    if (!clientId?.trim() || !clientSecret?.trim()) throw new Error('PROVIDER_UNAVAILABLE');
    const response = await send('/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, clientSecret }),
    });
    key = (await decode(response, authSchema)).apiKey;
    expiresAt = Date.now() + 115 * 60 * 1000;
  }
  async function request<T extends z.ZodType>(path: string, schema: T): Promise<z.output<T>> {
    if (!key || Date.now() >= expiresAt) await authenticate();
    let response = await send(path, { headers: { 'X-API-KEY': key! } });
    if (response.status === 401) {
      await authenticate();
      response = await send(path, { headers: { 'X-API-KEY': key! } });
    }
    return decode(response, schema);
  }
  async function readPage<T extends z.ZodType>(path: string, number: number, schema: T) {
    const result = await request(
      path,
      z.object({
        page: pageNumber,
        total: z.number().int().nonnegative(),
        totalPages: z.number().int().nonnegative(),
        results: z.array(schema).max(500),
      }),
    );
    if (
      result.page !== number ||
      result.results.length > result.total ||
      (result.total === 0 &&
        (result.totalPages > 1 || result.results.length !== 0 || number !== 1)) ||
      (result.total > 0 && (result.totalPages < number || result.results.length === 0))
    )
      throw new Error('PROVIDER_UNAVAILABLE');
    return { ...result, nextPage: number < result.totalPages ? number + 1 : null };
  }
  return {
    authenticate,
    async getItem(id: string) {
      if (mock) {
        if (id !== mockItemId) throw new Error('PROVIDER_UNAVAILABLE');
        return itemSchema.parse({
          id,
          connector: { id: 10 },
          status: 'UPDATED',
          executionStatus: 'SUCCESS',
        });
      }
      return request(`/items/${encodeURIComponent(id)}`, itemSchema);
    },
    async getConnector(id: number) {
      if (!Number.isInteger(id) || id < 0) throw new Error('PROVIDER_UNAVAILABLE');
      if (mock) {
        if (id !== 10) throw new Error('PROVIDER_UNAVAILABLE');
        return connectorSchema.parse({
          id,
          name: 'Banco sintético de demonstração',
          isSandbox: true,
        });
      }
      return request(`/connectors/${id}`, connectorSchema);
    },
    async listAccounts(itemId: string) {
      if (mock) {
        if (itemId !== mockItemId) throw new Error('PROVIDER_UNAVAILABLE');
        return [
          {
            id:
              slot === 'A'
                ? '33333333-3333-4333-8333-333333333333'
                : '55555555-5555-4555-8555-555555555555',
            itemId,
            name: `Conta sintética ${slot}`,
            type: 'BANK',
            subtype: 'CHECKING_ACCOUNT',
            currencyCode: 'BRL',
            balance: '950.25',
            updatedAt: '2026-11-09T02:00:00Z',
          },
          {
            id:
              slot === 'A'
                ? '44444444-4444-4444-8444-444444444444'
                : '66666666-6666-4666-8666-666666666666',
            itemId,
            name: `Cartão sintético ${slot}`,
            type: 'CREDIT',
            subtype: 'CREDIT_CARD',
            currencyCode: 'BRL',
            balance: '120.95',
            updatedAt: '2026-11-09T02:00:00Z',
          },
        ].map((value) => accountSchema.parse(value));
      }
      const page = await request(`/accounts?itemId=${encodeURIComponent(itemId)}`, accountsSchema);
      if (
        page.page !== 1 ||
        page.totalPages > 1 ||
        page.total !== page.results.length ||
        (page.total > 0 && page.totalPages === 0) ||
        page.results.some((account) => account.itemId !== itemId)
      )
        throw new Error('PROVIDER_UNAVAILABLE');
      return page.results;
    },
    async listTransactions(accountId: string, input: { page: number; from?: string; to?: string }) {
      z.uuid().parse(accountId);
      const cursor = transactionCursor.parse(input);
      if (mock) {
        const account = (await this.listAccounts(mockItemId)).find(
          (account) => account.id === accountId,
        );
        if (!account) throw new Error('PROVIDER_UNAVAILABLE');
        const result = providerTransactionSchema.parse({
          id: `mock-${slot}-${account.type}-1`,
          accountId,
          description: `Compra sintética ${slot}`,
          amount: account.type === 'BANK' ? '-120.95' : '120.95',
          currencyCode: 'BRL',
          type: 'DEBIT',
          status: account.type === 'BANK' ? 'POSTED' : 'PENDING',
          date: '2026-11-09T01:00:00Z',
          updatedAt: '2026-11-09T02:00:00Z',
        });
        const inRange =
          (!cursor.from || result.date.slice(0, 10) >= cursor.from) &&
          (!cursor.to || result.date.slice(0, 10) <= cursor.to);
        if (cursor.page !== 1) throw new Error('PROVIDER_UNAVAILABLE');
        return {
          page: 1,
          total: inRange ? 1 : 0,
          totalPages: inRange ? 1 : 0,
          results: inRange ? [result] : [],
          nextPage: null,
        };
      }
      const query = new URLSearchParams({ accountId, page: String(cursor.page), pageSize: '500' });
      if (cursor.from) query.set('from', cursor.from);
      if (cursor.to) query.set('to', cursor.to);
      const result = await readPage(
        `/transactions?${query}`,
        cursor.page,
        providerTransactionSchema,
      );
      if (result.results.some((entry) => entry.accountId !== accountId))
        throw new Error('PROVIDER_UNAVAILABLE');
      return result;
    },
    async listBills(accountId: string, number: number) {
      z.uuid().parse(accountId);
      pageNumber.parse(number);
      if (mock) {
        const account = (await this.listAccounts(mockItemId)).find(
          (account) => account.id === accountId && account.type === 'CREDIT',
        );
        if (!account || number !== 1) throw new Error('PROVIDER_UNAVAILABLE');
        return {
          page: 1,
          total: 1,
          totalPages: 1,
          results: [
            providerBillSchema.parse({
              id: `mock-bill-${slot}-1`,
              dueDate: '2026-11-15',
              totalAmount: '120.95',
              totalAmountCurrencyCode: 'BRL',
            }),
          ],
          nextPage: null,
        };
      }
      return readPage(
        `/bills?${new URLSearchParams({ accountId, page: String(number), pageSize: '500' })}`,
        number,
        providerBillSchema,
      );
    },
  };
}
