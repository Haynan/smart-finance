import 'server-only';
import { z } from 'zod';
import {
  connectorSchema,
  itemSchema,
  mockConnectionItems,
  type CredentialSlot,
} from '@/domain/connections';
import type { readEnv } from '@/lib/env/schema';

const base = 'https://api.pluggy.ai';
const authSchema = z.object({ apiKey: z.string().min(1) });
const accountSchema = z.object({
  id: z.uuid(),
  itemId: z.uuid(),
  name: z.string().min(1).max(200).nullable().default(null),
  type: z.enum(['BANK', 'CREDIT']),
  subtype: z.string().nullable().default(null),
  currencyCode: z.string().regex(/^[A-Z]{3}$/),
});
const accountsSchema = z.object({
  page: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().nonnegative(),
  results: z.array(accountSchema),
});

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
    if (!response.ok) throw new Error('PROVIDER_UNAVAILABLE');
    try {
      return schema.parse(await response.json());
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
  };
}
