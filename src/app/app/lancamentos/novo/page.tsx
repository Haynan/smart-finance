import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink as Link } from '@/components/private-link';
import { z } from 'zod';
import { notFound } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { obligationApprovalSchema } from '@/domain/money/responsibility';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { ManualEditor } from './manual-editor';

export default async function NewManualEntry({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const catalog = await readManualCatalog(client, membership.household_id);
  const shell = shellQuery(search);
  const id = search.obrigacao;
  if (id !== undefined && !z.uuid().safeParse(id).success) notFound();
  const row =
    typeof id === 'string'
      ? await client
          .from('obligations_read')
          .select('snapshot')
          .eq('household_id', membership.household_id)
          .eq('id', id)
          .maybeSingle()
      : null;
  if (row && !row.error && !row.data) notFound();
  const approved = obligationApprovalSchema.safeParse(row?.data?.snapshot);
  const failed = row && (row.error || !approved.success);
  return (
    <section className="section-group stack">
      <PageHeader title="Novo lançamento manual" />
      {!catalog || failed ? (
        <CollectionState state="error" />
      ) : !catalog.accounts.length ? (
        <p>Cadastre uma conta manual antes de registrar o movimento.</p>
      ) : (
        <ManualEditor
          catalog={catalog}
          shell={shell}
          obligation={
            typeof id === 'string' && approved.success ? { id, approval: approved.data } : null
          }
        />
      )}
      <Link className="action-link" href={`/app/contas?${shell}`}>
        Contas e categorias
      </Link>
      <Link
        className="action-link icon-action"
        href={`/app/compromissos/nova?${shell}`}
        aria-label="Registrar nova despesa e responsabilidade"
        title="Registrar nova despesa e responsabilidade"
      >
        <Icon name="plus" />
      </Link>
      <Link className="action-link" href={`/app/compromissos?${shell}`}>
        Vincular a uma compra existente
      </Link>
      <Link
        className="action-link icon-action"
        href={`/app/lancamentos?${shell}`}
        aria-label="Voltar aos lançamentos"
        title="Voltar aos lançamentos"
      >
        <Icon name="arrow-left" />
      </Link>
    </section>
  );
}
