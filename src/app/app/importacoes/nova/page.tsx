import { PageHeader } from '@/components/page-layout';
import { z } from 'zod';
import { notFound, redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { importBatchReadSchema, type ImportBatchRecord } from '@/domain/imports';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { ImportEditor } from '../import-editor';

export default async function NewFileImport({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const catalog = await readManualCatalog(client, membership.household_id);
  if (!catalog) return <CollectionState state="error" />;
  let resume: ImportBatchRecord | null = null;
  if (search.retomar !== undefined) {
    if (!z.uuid().safeParse(search.retomar).success || typeof search.retomar !== 'string')
      notFound();
    const result = await client
      .from('import_batches_read')
      .select('*')
      .eq('household_id', membership.household_id)
      .eq('id', search.retomar)
      .maybeSingle();
    if (result.error) return <CollectionState state="error" />;
    if (!result.data) notFound();
    const parsed = importBatchReadSchema.safeParse(result.data);
    if (!parsed.success) return <CollectionState state="error" />;
    if (parsed.data.state !== 'APPLYING')
      redirect(`/app/importacoes/${parsed.data.id}?${shellQuery(search)}`);
    resume = parsed.data;
  }
  const accounts = catalog.accounts
    .filter((account) => account.type !== 'CASH')
    .map(({ id, name, type, version }) => ({ id, name, type, version }));
  return (
    <section className="section-group stack">
      <PageHeader
        title={resume ? 'Continuar importação do extrato' : 'Importar extrato sintético'}
      />
      {accounts.length === 0 ? (
        <p>Cadastre uma conta bancária ou cartão antes de importar um extrato.</p>
      ) : (
        <ImportEditor accounts={accounts} resume={resume} />
      )}
    </section>
  );
}
