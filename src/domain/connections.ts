import { z } from 'zod';

export const connectionFields = z.strictObject({
  slot: z.enum(['A', 'B']),
  itemId: z.uuid({ error: 'Informe um identificador válido da conexão.' }),
});
export type CredentialSlot = z.infer<typeof connectionFields>['slot'];
export type ConnectionMode = 'mock' | 'sandbox' | 'personal';
export type FamilyEligibility = 'UNVERIFIED' | 'APPROVED' | 'DECLINED';
export const connectionModeLabels = {
  mock: 'Demonstração local',
  sandbox: 'Sandbox externo sintético',
  personal: 'Dados pessoais',
};
export const mockConnectionItems = {
  A: '11111111-1111-4111-8111-111111111111',
  B: '22222222-2222-4222-8222-222222222222',
} as const;
export const mockReconnectionItems = {
  A: '77777777-7777-4777-8777-777777777777',
  B: '88888888-8888-4888-8888-888888888888',
} as const;
const reason = z
  .string()
  .trim()
  .min(3, 'Explique o motivo com pelo menos três caracteres.')
  .max(500, 'Use até 500 caracteres.');
export const connectionFormFields = connectionFields.extend({ reason });
export const connectionStateFields = z.strictObject({ connectionId: z.uuid(), reason });
export const connectionStateResultSchema = z.object({
  id: z.uuid(),
  status: z.enum(['ACTIVE', 'PAUSED']),
  blockedCode: z.string().nullable(),
});
export const aliasFields = z.strictObject({
  connectionId: z.uuid(),
  accountId: z.uuid({ error: 'Selecione a conta do aplicativo.' }),
  externalAccountId: z.string().min(1, 'Selecione a conta da conexão.').max(200),
  reason,
});
export const reconnectFields = aliasFields.omit({ accountId: true }).extend({
  oldAliasId: z.uuid({ error: 'Selecione a correspondência anterior.' }),
  oldAliasVersion: z.number().int().positive(),
});
export const accountChoiceSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().nullable(),
  type: z.enum(['BANK', 'CREDIT_CARD']),
  currency: z.string().regex(/^[A-Z]{3}$/),
});
export type AccountChoice = z.infer<typeof accountChoiceSchema>;
export const connectionRecordSchema = z.object({
  id: z.uuid(),
  household_id: z.uuid(),
  owner_id: z.uuid(),
  slot: z.enum(['A', 'B']),
  mode: z.enum(['mock', 'sandbox', 'personal']),
  item_id: z.uuid(),
  connector_id: z.number().int().nonnegative(),
  connector_name: z.string().nullable(),
  status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED']),
  provider_status: z.string(),
  consent_expires_at: z.string().nullable(),
  last_attempt_at: z.string(),
  last_success_at: z.string().nullable(),
  last_error_code: z.string().nullable(),
  failure_kind: z.enum(['BLOCKED', 'TRANSIENT']).nullable(),
  version: z.number().int().positive(),
});

export function assertConnectionOwner(
  member: {
    member_order: number | null;
    active: boolean | null;
    shared_policy_accepted_at: string | null;
    accepted_policy_version: string | null;
    shared_policy_version: string | null;
  },
  slot: CredentialSlot,
) {
  if (
    !member.active ||
    ![0, 1].includes(member.member_order ?? -1) ||
    slot !== (member.member_order === 0 ? 'A' : 'B') ||
    !member.shared_policy_accepted_at ||
    !member.shared_policy_version ||
    member.accepted_policy_version !== member.shared_policy_version
  )
    throw new Error('FORBIDDEN');
}

export const connectorSchema = z.object({
  id: z.number().int().nonnegative(),
  name: z.string().min(1).max(160).nullable().default(null),
  isSandbox: z.boolean(),
});
export const itemSchema = z.object({
  id: z.uuid(),
  connector: z.object({ id: z.number().int().nonnegative() }),
  status: z.enum(['UPDATED', 'UPDATING', 'WAITING_USER_INPUT', 'LOGIN_ERROR', 'OUTDATED']),
  executionStatus: z.string().min(1).max(80).nullable().default(null),
  statusDetail: z.record(z.string(), z.unknown()).nullable().default(null),
  consentExpiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
});

export function assertProductReady(
  item: unknown,
  product: 'accounts' | 'transactions' | 'creditCards',
) {
  const parsed = itemSchema.safeParse(item);
  if (!parsed.success) throw new Error('PROVIDER_UNAVAILABLE');
  const value = parsed.data;
  if (value.consentExpiresAt && Date.parse(value.consentExpiresAt) <= Date.now())
    throw new Error('CONSENT_EXPIRED');
  if (
    ['USER_AUTHORIZATION_REVOKED', 'USER_AUTHORIZATION_NOT_GRANTED'].includes(
      value.executionStatus ?? '',
    ) ||
    ['LOGIN_ERROR', 'WAITING_USER_INPUT'].includes(value.status)
  )
    throw new Error('AUTHORIZATION_REQUIRED');
  if (value.status !== 'UPDATED') throw new Error('PROVIDER_UNAVAILABLE');
  if (value.executionStatus === 'SUCCESS') return;
  if (
    value.executionStatus === 'PARTIAL_SUCCESS' &&
    z.object({ isUpdated: z.literal(true) }).safeParse(value.statusDetail?.[product]).success
  )
    return;
  throw new Error('PROVIDER_UNAVAILABLE');
}

export function verifyConnection(
  mode: ConnectionMode,
  itemId: string,
  item: unknown,
  connector: unknown,
) {
  const parsedItem = itemSchema.safeParse(item);
  const parsedConnector = connectorSchema.safeParse(connector);
  if (
    !parsedItem.success ||
    !parsedConnector.success ||
    parsedItem.data.id !== itemId ||
    parsedItem.data.connector.id !== parsedConnector.data.id
  )
    throw new Error('PROVIDER_UNAVAILABLE');
  if (parsedConnector.data.isSandbox !== (mode !== 'personal')) throw new Error('FORBIDDEN');
  return {
    itemId: parsedItem.data.id,
    connectorId: parsedConnector.data.id,
    connectorName: parsedConnector.data.name,
    status: parsedItem.data.status,
    consentExpiresAt: parsedItem.data.consentExpiresAt,
  };
}

export function assertFamilyEligibility(
  mode: ConnectionMode,
  status: FamilyEligibility,
  hasOtherPersonalOwner: boolean,
) {
  if (mode === 'personal' && hasOtherPersonalOwner && status !== 'APPROVED')
    throw new Error('FORBIDDEN');
}
