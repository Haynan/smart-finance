import { z } from 'zod';
import { afterCursorSchema } from './imports';
import { civilDate } from './dates/civil';

export const syncStateSchema = z.enum(['PENDING', 'RUNNING', 'RETRY', 'BLOCKED', 'COMPLETE']);
export const syncJobResultSchema = z.object({ jobId: z.uuid(), state: syncStateSchema });
export const syncJobReadSchema = z.object({
  id: z.uuid(),
  state: syncStateSchema,
  version: z.number().int().positive(),
  next_attempt_at: z.iso.datetime({ offset: true }).nullable(),
  last_error_code: z.string().nullable(),
  consecutive_failures: z.number().int().nonnegative(),
});
const cursorSchema = z.union([
  z.strictObject({ after: afterCursorSchema.nullable() }),
  z.strictObject({ page: z.number().int().min(1).max(100000) }),
]);
export const syncContextSchema = z.object({
  id: z.uuid(),
  version: z.number().int().positive(),
  leaseToken: z.uuid(),
  leaseUntil: z.iso.datetime({ offset: true }),
  connection: z.object({
    id: z.uuid(),
    slot: z.enum(['A', 'B']),
    mode: z.enum(['mock', 'sandbox', 'personal']),
    itemId: z.uuid(),
    connectorId: z.number().int().nonnegative(),
    version: z.number().int().positive(),
  }),
  task: z
    .object({
      id: z.uuid(),
      aliasId: z.uuid(),
      aliasVersion: z.number().int().positive(),
      accountId: z.uuid(),
      externalAccountId: z.string().min(1).max(200),
      type: z.enum(['BANK', 'CREDIT_CARD']),
      currency: z.string().regex(/^[A-Z]{3}$/),
      kind: z.enum(['WINDOW', 'PENDING_IDS', 'UPSERT_IDS', 'DELETE_IDS', 'CREATED_SINCE', 'BILLS']),
      ids: z.array(z.string().min(1).max(200)).max(500),
      cursor: cursorSchema,
      from: civilDate.nullable(),
      to: civilDate.nullable(),
      createdAtFrom: z.iso.datetime({ offset: true }).nullable(),
    })
    .refine((task) => (task.kind === 'BILLS' ? 'page' in task.cursor : 'after' in task.cursor))
    .refine((task) => task.kind !== 'WINDOW' || (!!task.from && !!task.to && task.from <= task.to))
    .refine((task) => task.kind !== 'CREATED_SINCE' || !!task.createdAtFrom)
    .refine(
      (task) =>
        !['PENDING_IDS', 'UPSERT_IDS', 'DELETE_IDS'].includes(task.kind) || task.ids.length > 0,
    ),
});
export type SyncContext = z.infer<typeof syncContextSchema>;

const identifier = z.string().trim().min(1).max(200);
const notification = z.object({
  event: z
    .string()
    .regex(/^[a-z_]+\/[a-z_]+$/)
    .max(100),
  clientId: identifier,
  eventId: identifier.optional(),
});
const itemEvents = new Set([
  'item/created',
  'item/updated',
  'item/error',
  'item/deleted',
  'item/login_succeeded',
  'item/waiting_user_input',
  'item/waiting_user_action',
]);
const transactionEvents = new Set([
  'transactions/created',
  'transactions/updated',
  'transactions/deleted',
]);
export type SyncFilter = {
  accountId?: string;
  ids?: string[];
  createdAtFrom?: string;
  deleted?: true;
};
export type WebhookSignal =
  | { kind: 'SYNC'; event: string; eventId: string | null; itemId: string; filter: SyncFilter }
  | { kind: 'IGNORED'; event: string };

export function parseWebhook(value: unknown, expectedClientId: string): WebhookSignal {
  const base = notification.parse(value);
  if (
    base.clientId !== expectedClientId ||
    (!itemEvents.has(base.event) && !transactionEvents.has(base.event))
  )
    return { kind: 'IGNORED', event: base.event };
  const item = z.object({ itemId: z.uuid() }).parse(value);
  let filter: SyncFilter = {};
  if (transactionEvents.has(base.event)) {
    const transaction = z
      .object({
        accountId: z.uuid(),
        transactionIds: z.array(identifier).min(1).max(2000).optional(),
        transactionsCreatedAtFrom: z.iso.datetime({ offset: true }).optional(),
        createdTransactionsLink: z.string().min(1).max(2048).optional(),
      })
      .parse(value);
    filter = { accountId: transaction.accountId };
    if (transaction.transactionIds) filter.ids = [...new Set(transaction.transactionIds)];
    if (base.event !== 'transactions/created' && !filter.ids) throw new Error('INVALID_PAYLOAD');
    if (base.event === 'transactions/deleted') filter.deleted = true;
    if (transaction.transactionsCreatedAtFrom)
      filter.createdAtFrom = transaction.transactionsCreatedAtFrom;
    if (transaction.createdTransactionsLink) {
      const url = new URL(transaction.createdTransactionsLink);
      if (
        url.origin !== 'https://api.pluggy.ai' ||
        url.username ||
        url.password ||
        url.hash ||
        !['/transactions', '/v2/transactions'].includes(url.pathname) ||
        [...url.searchParams.keys()].some((key) => !['accountId', 'createdAtFrom'].includes(key)) ||
        url.searchParams.getAll('accountId').length !== 1 ||
        url.searchParams.getAll('createdAtFrom').length !== 1 ||
        url.searchParams.get('accountId') !== transaction.accountId
      )
        throw new Error('INVALID_PAYLOAD');
      const created = z.iso.datetime({ offset: true }).parse(url.searchParams.get('createdAtFrom'));
      if (filter.createdAtFrom && Date.parse(created) !== Date.parse(filter.createdAtFrom))
        throw new Error('INVALID_PAYLOAD');
      filter.createdAtFrom = created;
    }
    if (base.event === 'transactions/created' && !filter.ids && !filter.createdAtFrom)
      throw new Error('INVALID_PAYLOAD');
  }
  return {
    kind: 'SYNC',
    event: base.event,
    eventId: base.eventId ?? null,
    itemId: item.itemId,
    filter,
  };
}
