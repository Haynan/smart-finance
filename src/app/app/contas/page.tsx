import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { CollectionState } from '@/components/collection-state';
import { shellQuery } from '@/domain/navigation';
import { AccountForm, CategoryForm } from './catalog-forms';
import { AccountCollection, CategoryCollection } from './account-collection';
import { FormPanel } from '@/components/form-panel';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
export default async function Accounts({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const catalog = await readManualCatalog(client, membership.household_id);
  const shell = shellQuery(await searchParams);
  return (
    <section className="stack">
      <PageHeader
        title="Contas e categorias"
        actions={
          <>
            <Button asChild variant="outline">
              <Link href={`/app/contas/faturas?${shell}`}>Faturas dos cartões</Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={`/app/contas/parcelamentos?${shell}`}>Compras parceladas</Link>
            </Button>
            <Button
              asChild
              size="icon"
              aria-label="Novo lançamento manual"
              title="Novo lançamento manual"
            >
              <Link href={`/app/lancamentos/novo?${shell}`}>
                <Icon name="plus" />
              </Link>
            </Button>
          </>
        }
      />
      {!catalog ? (
        <CollectionState state="error" />
      ) : (
        <>
          <ContentPanel title="Contas" flush>
            <div className="collection-toolbar">
              <FormPanel title="Nova conta">
                <AccountForm members={catalog.members} />
              </FormPanel>
            </div>
            {!catalog.accounts.length ? (
              <p>Nenhuma conta cadastrada.</p>
            ) : (
              <AccountCollection catalog={catalog} />
            )}
          </ContentPanel>
          <ContentPanel title="Categorias" flush>
            <div className="collection-toolbar">
              <FormPanel title="Nova categoria">
                <CategoryForm />
              </FormPanel>
            </div>
            {!catalog.categories.length ? (
              <p>Nenhuma categoria cadastrada.</p>
            ) : (
              <CategoryCollection rows={catalog.categories} />
            )}
          </ContentPanel>
        </>
      )}
    </section>
  );
}
