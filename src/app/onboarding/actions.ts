'use server';
import { redirect } from 'next/navigation';
import { requireAccess } from '@/server/auth/access';
import { z } from 'zod';
import { onboardingFields, onboardingSteps } from '@/domain/onboarding';
import { parseResult, type CommandResult } from '@/server/commands/result';

const preparation = z.object({
  fields: onboardingFields,
  step: z.enum(onboardingSteps),
  version: z.number().int().nonnegative(),
  key: z.uuid(),
});
export async function savePreparation(
  fields: unknown,
  step: unknown,
  version: unknown,
  key: unknown,
): Promise<CommandResult> {
  const parsed = preparation.safeParse({ fields, step, version, key });
  if (!parsed.success)
    return {
      ok: false,
      code: 'VALIDATION_ERROR',
      message: 'Revise os dados da preparação.',
      correlationId: crypto.randomUUID(),
    };
  try {
    const { client } = await requireAccess();
    const { fields, step, version, key } = parsed.data;
    const response = await client.rpc('save_onboarding', {
      p_name: fields.name,
      p_income: fields.income ?? undefined,
      p_period: fields.period ?? undefined,
      p_cutoff: fields.cutoff ?? undefined,
      p_step: step,
      p_version: version,
      p_key: key,
    });
    return parseResult(response.error ? null : response.data);
  } catch {
    return {
      ok: false,
      code: 'PROVIDER_UNAVAILABLE',
      message: 'Não foi possível salvar. Confira sua sessão e tente novamente.',
      correlationId: crypto.randomUUID(),
    };
  }
}

export async function acceptPolicy(form: FormData) {
  const { client, membership } = await requireAccess(false);
  if (form.get('accept') !== 'yes') return;
  const { error } = await client.rpc('accept_shared_policy', { p_version: membership.version! });
  if (error) redirect('/onboarding?error=save');
  redirect('/settings/security');
}
