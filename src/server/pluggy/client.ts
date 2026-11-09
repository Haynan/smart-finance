import 'server-only';
import { z } from 'zod';
import { connectorSchema, itemSchema, type CredentialSlot } from '@/domain/connections';
import type { readEnv } from '@/lib/env/schema';

const base = 'https://api.pluggy.ai';
const authSchema = z.object({ apiKey: z.string().min(1) });

export function createPluggyClient(slot: CredentialSlot, config: ReturnType<typeof readEnv>) {
  const mock = config.PLUGGY_MODE === 'mock';
  const mockItemId =
    slot === 'A' ? '11111111-1111-4111-8111-111111111111' : '22222222-2222-4222-8222-222222222222';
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
        return itemSchema.parse({ id, connector: { id: 10 }, status: 'UPDATED' });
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
  };
}
