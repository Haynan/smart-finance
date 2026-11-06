import 'server-only';
import { redirect } from 'next/navigation';
import { createAuthClient } from './client';
import { assertAccess } from './policy';

export async function requireAccess(requireMfa = true) {
  const client = await createAuthClient();
  const { data, error } = await client.auth.getClaims();
  if (error || !data?.claims.sub) throw new Error('AUTH_REQUIRED');
  const result = await client.from('my_membership').select('*').maybeSingle();
  const membership = result.error ? null : result.data;
  if (!membership?.user_id || !membership.active || !membership.version || !membership.household_id)
    throw new Error('FORBIDDEN');
  assertAccess(data.claims, { user_id: membership.user_id, active: membership.active }, requireMfa);
  return { client, claims: data.claims, membership };
}

export async function accessPage(requireMfa = true) {
  try {
    return await requireAccess(requireMfa);
  } catch (error) {
    if (error instanceof Error && error.message === 'MFA_REQUIRED') redirect('/settings/security');
    redirect('/login?error=access');
  }
}

export async function privatePage() {
  const session = await accessPage();
  const member = session.membership;
  if (
    !member.shared_policy_accepted_at ||
    member.accepted_policy_version !== member.shared_policy_version
  )
    redirect('/onboarding');
  return session;
}
