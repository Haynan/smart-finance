import 'server-only';
import { z } from 'zod';
import {
  connectorSchema,
  itemSchema,
  mockConnectionItems,
  mockReconnectionItems,
  type CredentialSlot,
} from '@/domain/connections';
import type { readEnv } from '@/lib/env/schema';
import { civilDate } from '@/domain/dates/civil';
import { afterCursorSchema } from '@/domain/imports';
import { providerAccountSchema, providerBillSchema } from '@/domain/provider-data';
import { transientTransactionSchema } from './counterparty';

const base = 'https://api.pluggy.ai';
const expiredMockItem = '33333333-3333-4333-8333-333333333331';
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
  .strictObject({
    after: afterCursorSchema.optional(),
    from: civilDate.optional(),
    to: civilDate.optional(),
    createdAtFrom: z.iso.datetime({ offset: true }).optional(),
    ids: z.array(z.string().min(1).max(200)).min(1).max(500).optional(),
  })
  .refine((value) => !value.from || !value.to || value.from <= value.to)
  .refine((value) => !value.from || !value.createdAtFrom);

function nextTransactionCursor(next: string | null, query: URLSearchParams) {
  if (next === null) return null;
  if (!next.startsWith('?') || next.includes('#') || next.length > 65536)
    throw new Error('PROVIDER_UNAVAILABLE');
  const values = new URLSearchParams(next.slice(1));
  for (const [name, value] of values) {
    if (values.getAll(name).length !== 1 || (name !== 'after' && query.get(name) !== value))
      throw new Error('PROVIDER_UNAVAILABLE');
  }
  const after = afterCursorSchema.safeParse(values.get('after'));
  if (
    values.get('accountId') !== query.get('accountId') ||
    !after.success ||
    after.data === query.get('after')
  )
    throw new Error('PROVIDER_UNAVAILABLE');
  return after.data;
}
const moneyKeys = new Set([
  'amount',
  'balance',
  'totalAmount',
  'amountInAccountCurrency',
  'minimumPaymentAmount',
  'availableCreditLimit',
  'creditLimit',
]);
export interface PluggyCallBudget {
  reserve(): Promise<void>;
  defer(seconds: number): Promise<void>;
}
type PluggyErrorCode =
  | 'CREDENTIALS_REQUIRED'
  | 'AUTHORIZATION_REQUIRED'
  | 'PROVIDER_REJECTED'
  | 'PROVIDER_UNAVAILABLE'
  | 'QUOTA_BLOCKED'
  | 'RATE_LIMITED';
export class PluggyError extends Error {
  constructor(
    readonly code: PluggyErrorCode,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super('PROVIDER_UNAVAILABLE');
  }
  get retryable() {
    return (
      this.code === 'PROVIDER_UNAVAILABLE' ||
      this.code === 'RATE_LIMITED' ||
      (this.code === 'QUOTA_BLOCKED' && this.retryAfterSeconds !== null)
    );
  }
}
export class PluggyRateLimitError extends PluggyError {
  constructor(retryAfterSeconds: number | null) {
    super('RATE_LIMITED', retryAfterSeconds);
  }
}
function retryAfter(raw: string | null) {
  if (raw === null || raw.length > 100) return null;
  const seconds = /^\d+$/.test(raw)
    ? Number(raw)
    : Math.ceil((Date.parse(raw) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds >= 0 && seconds <= 2147483647 ? seconds : null;
}

export function createPluggyClient(
  slot: CredentialSlot,
  config: ReturnType<typeof readEnv>,
  budget: PluggyCallBudget,
) {
  const mock = config.PLUGGY_MODE === 'mock';
  const mockItemId = mockConnectionItems[slot];
  const renewedItemId = mockReconnectionItems[slot];
  let key: string | null = null;
  let expiresAt = 0;

  function mockAccounts(itemId: string) {
    if (slot === 'A' && itemId === expiredMockItem) return [];
    if (itemId !== mockItemId && itemId !== renewedItemId) throw new Error('PROVIDER_UNAVAILABLE');
    const renewed = itemId === renewedItemId;
    const ids =
      slot === 'A'
        ? renewed
          ? ['99999999-9999-4999-8999-999999999999', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa']
          : ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444']
        : renewed
          ? ['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', 'cccccccc-cccc-4ccc-8ccc-cccccccccccc']
          : ['55555555-5555-4555-8555-555555555555', '66666666-6666-4666-8666-666666666666'];
    return ids.map((id, index) =>
      accountSchema.parse({
        id,
        itemId,
        name: `${index === 0 ? 'Conta sintética' : 'Cartão sintético'} ${slot}${renewed ? (index === 0 ? ' reconectada' : ' reconectado') : ''}`,
        type: index === 0 ? 'BANK' : 'CREDIT',
        subtype: index === 0 ? 'CHECKING_ACCOUNT' : 'CREDIT_CARD',
        currencyCode: 'BRL',
        balance: index === 0 ? '950.25' : '120.95',
        updatedAt: '2026-11-09T02:00:00Z',
      }),
    );
  }
  function mockAccount(accountId: string) {
    const account = [...mockAccounts(mockItemId), ...mockAccounts(renewedItemId)].find(
      (candidate) => candidate.id === accountId,
    );
    if (!account) throw new Error('PROVIDER_UNAVAILABLE');
    return account;
  }

  async function send(path: string, init: RequestInit = {}) {
    if (!budget || typeof budget.reserve !== 'function' || typeof budget.defer !== 'function')
      throw new PluggyError('QUOTA_BLOCKED');
    await budget.reserve();
    try {
      return await fetch(`${base}${path}`, {
        ...init,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
    } catch {
      throw new PluggyError('PROVIDER_UNAVAILABLE');
    }
  }
  async function decode<T extends z.ZodType>(response: Response, schema: T): Promise<z.output<T>> {
    if (response.status === 429) {
      const seconds =
        Math.max(
          retryAfter(response.headers.get('Retry-After')) ?? 0,
          retryAfter(response.headers.get('RateLimit-Reset')) ?? 0,
        ) || 60;
      try {
        await budget.defer(seconds);
      } finally {
        throw new PluggyRateLimitError(seconds);
      }
    }
    if (response.status === 401) throw new PluggyError('CREDENTIALS_REQUIRED');
    if (response.status === 403) throw new PluggyError('AUTHORIZATION_REQUIRED');
    if (response.status === 400 || response.status === 404)
      throw new PluggyError('PROVIDER_REJECTED');
    if (!response.ok) throw new PluggyError('PROVIDER_UNAVAILABLE');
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
      throw new PluggyError('PROVIDER_UNAVAILABLE');
    }
  }
  async function authenticate() {
    if (mock) return;
    const clientId = config[`PLUGGY_${slot}_CLIENT_ID`];
    const clientSecret = config[`PLUGGY_${slot}_CLIENT_SECRET`];
    if (!clientId?.trim() || !clientSecret?.trim()) throw new PluggyError('CREDENTIALS_REQUIRED');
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
        const expired = slot === 'A' && id === expiredMockItem;
        if (id !== mockItemId && id !== renewedItemId && !expired)
          throw new Error('PROVIDER_UNAVAILABLE');
        return itemSchema.parse({
          id,
          connector: { id: 10 },
          status: 'UPDATED',
          executionStatus: 'SUCCESS',
          ...(expired ? { consentExpiresAt: '2020-01-01T00:00:00Z' } : {}),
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
        return mockAccounts(itemId);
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
    async listTransactions(accountId: string, input: z.input<typeof transactionCursor>) {
      z.uuid().parse(accountId);
      const cursor = transactionCursor.parse(input);
      if (mock) {
        const account = mockAccount(accountId);
        const renewed = account.itemId === renewedItemId;
        const result = transientTransactionSchema.parse({
          id: `mock-${slot}-${account.type}${renewed ? '-renewed' : ''}-1`,
          providerId: `synthetic-bank-${slot}-${account.type}-1`,
          accountId,
          description: `Compra sintética ${slot}`,
          amount: account.type === 'BANK' ? '-120.95' : '120.95',
          currencyCode: 'BRL',
          type: 'DEBIT',
          status: account.type === 'BANK' ? 'POSTED' : 'PENDING',
          date: '2026-11-09T01:00:00Z',
          updatedAt: '2026-11-09T02:00:00Z',
        });
        const records = renewed
          ? [
              result,
              {
                ...result,
                id: `mock-${slot}-${account.type}-purchase-2`,
                providerId: `synthetic-bank-${slot}-${account.type}-2`,
              },
            ]
          : [result];
        if (cursor.after) throw new Error('PROVIDER_UNAVAILABLE');
        if (cursor.ids)
          z.array(
            z.union([
              z.uuid(),
              z.string().regex(/^mock-[AB]-(BANK|CREDIT)(?:-renewed|-purchase)?-[1-9]\d{0,5}$/),
            ]),
          ).parse(cursor.ids);
        const results = records.filter(
          (entry) =>
            (!cursor.from || entry.date.slice(0, 10) >= cursor.from) &&
            (!cursor.to || entry.date.slice(0, 10) <= cursor.to) &&
            (!cursor.createdAtFrom ||
              Date.parse(cursor.createdAtFrom) <= Date.parse('2026-11-09T02:00:00Z')) &&
            (!cursor.ids || cursor.ids.includes(entry.id)),
        );
        return { results, nextAfter: null };
      }
      if (cursor.ids) z.array(z.uuid()).parse(cursor.ids);
      const query = new URLSearchParams({ accountId });
      if (cursor.after) query.set('after', cursor.after);
      if (cursor.from) query.set('dateFrom', cursor.from);
      if (cursor.to) query.set('dateTo', cursor.to);
      if (cursor.createdAtFrom) query.set('createdAtFrom', cursor.createdAtFrom);
      if (cursor.ids) query.set('ids', cursor.ids.join(','));
      const result = await request(
        `/v2/transactions?${query}`,
        z.object({
          results: z.array(transientTransactionSchema).max(500),
          next: z.string().nullable(),
        }),
      );
      if (
        result.results.some(
          (entry) =>
            entry.accountId !== accountId || (cursor.ids && !cursor.ids.includes(entry.id)),
        )
      )
        throw new Error('PROVIDER_UNAVAILABLE');
      return { results: result.results, nextAfter: nextTransactionCursor(result.next, query) };
    },
    async listBills(accountId: string, number: number) {
      z.uuid().parse(accountId);
      pageNumber.parse(number);
      if (mock) {
        const account = mockAccount(accountId);
        if (account.type !== 'CREDIT' || number !== 1) throw new Error('PROVIDER_UNAVAILABLE');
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
