import { z } from 'zod';
import { notFound } from 'next/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { readRuleTransactionContext } from '@/server/classification-rules';
import { readManualCatalog } from '@/server/manual-catalog';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { RuleEditor } from '../rule-editor';
export default async function NewRule({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    search = await searchParams,
    shell = shellQuery(search);
  const source = search.lancamento;
  if (source !== undefined && !z.uuid().safeParse(source).success) notFound();
  const [catalog, context, row] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    typeof source === 'string'
      ? readRuleTransactionContext(client, membership.household_id, source)
      : null,
    typeof source === 'string'
      ? client
          .from('review_transactions_read')
          .select('description,account_id')
          .eq('household_id', membership.household_id)
          .eq('id', source)
          .maybeSingle()
      : null,
  ]);
  return (
    <>
      {!catalog || (source && (!context || row?.error || !row?.data)) ? (
        <CollectionState state="error" />
      ) : (
        <RuleEditor
          catalog={catalog}
          shell={shell}
          context={
            context
              ? {
                  ...context,
                  description: row?.data?.description,
                  accountId: row?.data?.account_id,
                }
              : undefined
          }
        />
      )}
      {typeof source === 'string' && (
        <Link className="action-link" href={`/app/lancamentos/${source}?${shell}`}>
          Voltar ao lançamento de origem
        </Link>
      )}
      <Link className="action-link" href={`/app/configuracoes/regras?${shell}`}>
        Voltar às regras
      </Link>
    </>
  );
}
