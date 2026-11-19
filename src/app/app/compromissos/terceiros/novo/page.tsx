import { CollectionState } from '@/components/collection-state';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import { TIME_ZONE } from '@/domain/dates/calendar';
import { incomePeriod } from '@/domain/money/income';
import { shellQuery } from '@/domain/navigation';
import { privatePage } from '@/server/auth/access';
import { createCashLoan, listCashLoanReceipts, previewCashLoan } from '../actions';
import { cashLoanRoute } from '../cash-loan-summary';
import { CashLoanWizard } from './cash-loan-wizard';

export default async function NewCashLoan({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const period =
    typeof search.periodo === 'string' && incomePeriod.safeParse(search.periodo + '-01').success
      ? search.periodo
      : new Intl.DateTimeFormat('sv-SE', {
          year: 'numeric',
          month: '2-digit',
          timeZone: TIME_ZONE,
        }).format(new Date());
  const shell = shellQuery({ ...search, periodo: period });
  const [creditors, people] = await Promise.all([
    client
      .from('third_parties_read')
      .select('id,name', { count: 'exact' })
      .eq('household_id', membership.household_id)
      .order('name')
      .order('id'),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id)
      .eq('active', true)
      .order('member_order'),
  ]);
  const members = people.data;
  const list = creditors.data;
  return (
    <section className="stack">
      <PageHeader
        title="Novo empréstimo"
        actions={
          <Button
            asChild
            size="icon"
            variant="outline"
            aria-label="Voltar aos compromissos com terceiros"
            title="Voltar aos compromissos com terceiros"
          >
            <PrivateLink href={`${cashLoanRoute}?${shell}`}>
              <Icon name="arrow-left" />
            </PrivateLink>
          </Button>
        }
      />
      {!creditors.error &&
      !people.error &&
      list &&
      creditors.count === list.length &&
      members?.length === 2 ? (
        <CashLoanWizard
          creditors={list}
          members={[
            { id: members[0].id, name: members[0].profiles.display_name },
            { id: members[1].id, name: members[1].profiles.display_name },
          ]}
          shell={shell}
          createAction={createCashLoan}
          previewAction={previewCashLoan}
          readReceiptsAction={listCashLoanReceipts}
        />
      ) : (
        <CollectionState state="error" />
      )}
    </section>
  );
}
