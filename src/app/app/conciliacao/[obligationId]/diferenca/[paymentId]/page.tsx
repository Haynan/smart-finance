import { notFound } from 'next/navigation';
import { z } from 'zod';
import { CollectionState } from '@/components/collection-state';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { bankDifferenceSchema } from '@/domain/bank-difference';
import { policySchema } from '@/domain/money/responsibility';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { readManualCatalog } from '@/server/manual-catalog';
import { AllocationDifference } from './allocation-difference';

export default async function BankDifferencePage({
  params,
  searchParams,
}: {
  params: Promise<{ obligationId: string; paymentId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { obligationId, paymentId } = await params;
  if (!z.uuid().safeParse(obligationId).success || !z.uuid().safeParse(paymentId).success)
    notFound();
  const shell = shellQuery(await searchParams);
  const paymentHref = `/app/acerto/pagamentos/${paymentId}${shell ? `?${shell}` : ''}`;
  const response = await client.rpc('read_bank_difference', {
    p_payment_id: paymentId,
    p_obligation_id: obligationId,
  });
  const result = parseResult(response.error ? null : response.data, bankDifferenceSchema);
  if (!result.ok && result.code === 'FORBIDDEN') notFound();
  const difference =
    result.ok && result.data.obligationId === obligationId && result.data.paymentId === paymentId
      ? result.data
      : null;
  const recurrence = difference?.recurrence;
  const [catalog, recurring] = difference
    ? await Promise.all([
        readManualCatalog(client, membership.household_id),
        recurrence?.nextPeriod
          ? client
              .from('recurrences_read')
              .select('kind,responsibility')
              .eq('household_id', membership.household_id)
              .eq('id', recurrence.id)
              .maybeSingle()
          : null,
      ])
    : [null, null];
  const policy = policySchema.safeParse(recurring?.data?.responsibility);
  const futureCustomAmounts =
    policy.success && recurring?.data?.kind !== 'VARIABLE'
      ? policy.data.mode === 'CUSTOM_AMOUNT'
      : null;
  const members =
    difference && catalog?.members.every((member, index) => member.id === difference.members[index])
      ? catalog.members
      : null;
  return (
    <section className="stack">
      <PageHeader
        title="Diferença do pagamento"
        actions={
          <Button
            asChild
            variant="outline"
            size="icon"
            aria-label="Voltar ao pagamento"
            title="Voltar ao pagamento"
          >
            <PrivateLink href={paymentHref} prefetch={false}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {difference ? (
        <AllocationDifference
          difference={difference}
          members={members}
          categories={catalog?.categories.filter(({ archived }) => !archived) ?? []}
          futureCustomAmounts={futureCustomAmounts}
          paymentHref={paymentHref}
        />
      ) : (
        <CollectionState state="error" />
      )}
    </section>
  );
}
