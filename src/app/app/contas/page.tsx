import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { CollectionState } from '@/components/collection-state';
import { MoneyValue } from '@/components/financial-fields';
import { accountTypeLabels, categoryKindLabels } from '@/components/manual-summary';
import { shellQuery } from '@/domain/navigation';
import { AccountForm, CategoryForm, CategoryToggle } from './catalog-forms';

export default async function Accounts({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const catalog = await readManualCatalog(client, membership.household_id);
  const shell = shellQuery(await searchParams);
  return (
    <section>
      <h2>Contas e categorias</h2>
      <p>Cadastros manuais com dados sintéticos. Nenhuma conta bancária está conectada.</p>
      <Link className="action-link" href={`/app/lancamentos/novo?${shell}`}>
        Novo lançamento manual
      </Link>
      {!catalog ? (
        <CollectionState state="error" />
      ) : (
        <>
          <AccountForm members={catalog.members} />
          {!catalog.accounts.length ? (
            <p>Nenhuma conta cadastrada.</p>
          ) : (
            <ul className="purchase-list">
              {catalog.accounts.map((account) => (
                <li key={account.id}>
                  <h3>{account.name}</h3>
                  <p>
                    {accountTypeLabels[account.type]} ·{' '}
                    {account.ownership === 'JOINT'
                      ? 'Conjunta'
                      : (catalog.members.find((m) => m.id === account.ownerId)?.name ??
                        'Titular não disponível')}
                  </p>
                  <p>
                    Saldo informado: <MoneyValue cents={account.balanceCents} />
                  </p>
                  <p>O cadastro não presume saldo inicial nem confirma movimentos.</p>
                </li>
              ))}
            </ul>
          )}
          <CategoryForm />
          {!catalog.categories.length ? (
            <p>Nenhuma categoria cadastrada.</p>
          ) : (
            <ul className="purchase-list">
              {catalog.categories.map((category) => (
                <li key={category.id}>
                  <h3>{category.name}</h3>
                  <p>
                    {categoryKindLabels[category.kind]} ·{' '}
                    {category.archived ? 'Arquivada' : 'Ativa'}
                  </p>
                  <CategoryToggle key={`${category.id}:${category.version}`} category={category} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
