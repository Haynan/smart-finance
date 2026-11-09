import { z } from 'zod';

export const connectionFields = z.strictObject({ slot: z.enum(['A', 'B']), itemId: z.uuid() });
export type CredentialSlot = z.infer<typeof connectionFields>['slot'];
export type ConnectionMode = 'mock' | 'sandbox' | 'personal';
export type FamilyEligibility = 'UNVERIFIED' | 'APPROVED' | 'DECLINED';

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
  consentExpiresAt: z.iso.datetime({ offset: true }).nullable().default(null),
});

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
