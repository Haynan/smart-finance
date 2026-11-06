'use server';
import { redirect } from 'next/navigation';
import { requireAccess } from '@/server/auth/access';

export async function acceptPolicy(form: FormData) {
  const { client, membership } = await requireAccess(false);
  if (form.get('accept') !== 'yes') return;
  const { error } = await client.rpc('accept_shared_policy', { p_version: membership.version! });
  if (error) redirect('/onboarding?error=save');
  redirect('/settings/security');
}
