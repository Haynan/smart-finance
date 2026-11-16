import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { CollectionState } from '@/components/collection-state';
import { shellQuery } from '@/domain/navigation';
import { AccountForm, CategoryForm } from './catalog-forms';
import { AccountCollection, CategoryCollection } from './account-collection';
import { FormPanel } from '@/components/form-panel';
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
      <header className="page-title">
        <div>
          <h2>Contas e categorias</h2>
          <p>Cadastros sintéticos. Saldos informados não confirmam pagamentos.</p>
        </div>
        <Link className="action-link" href={`/app/lancamentos/novo?${shell}`}>
          Novo lançamento manual
        </Link>
      </header>
      {!catalog ? (
        <CollectionState state="error" />
      ) : (
        <>
          <section className="section-group">
            <div className="collection-toolbar">
              <h3>Contas</h3>
              <FormPanel title="Nova conta">
                <AccountForm members={catalog.members} />
              </FormPanel>
            </div>
            {!catalog.accounts.length ? (
              <p>Nenhuma conta cadastrada.</p>
            ) : (
              <AccountCollection catalog={catalog} />
            )}
          </section>
          <section className="section-group">
            <div className="collection-toolbar">
              <h3>Categorias</h3>
              <FormPanel title="Nova categoria">
                <CategoryForm />
              </FormPanel>
            </div>
            {!catalog.categories.length ? (
              <p>Nenhuma categoria cadastrada.</p>
            ) : (
              <CategoryCollection rows={catalog.categories} />
            )}
          </section>
        </>
      )}
    </section>
  );
}
