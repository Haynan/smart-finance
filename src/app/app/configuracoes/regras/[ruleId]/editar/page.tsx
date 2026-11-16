import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { z } from 'zod';
import { notFound } from 'next/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { readClassificationRule } from '@/server/classification-rules';
import { readManualCatalog } from '@/server/manual-catalog';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { RuleEditor } from '../../rule-editor';
export default async function EditRule({
  params,
  searchParams,
}: {
  params: Promise<{ ruleId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    { ruleId } = await params,
    shell = shellQuery(await searchParams);
  if (!z.uuid().safeParse(ruleId).success) notFound();
  const [catalog, rule] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    readClassificationRule(client, membership.household_id, ruleId),
  ]);
  return (
    <section className="section-group stack">
      <PageHeader title="Editar regra" />
      {!catalog || !rule ? (
        <CollectionState state="error" />
      ) : (
        <RuleEditor
          key={`${rule.id}:${rule.version}`}
          initial={rule}
          catalog={catalog}
          shell={shell}
        />
      )}
      <Link
        className="action-link icon-action"
        href={`/app/configuracoes/regras/${ruleId}?${shell}`}
        aria-label="Voltar ao detalhe da regra"
        title="Voltar ao detalhe da regra"
      >
        <Icon name="arrow-left" />
      </Link>
    </section>
  );
}
