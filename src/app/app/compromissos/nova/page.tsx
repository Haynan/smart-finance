import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { incomePeriod } from '@/domain/money/income';
import { CollectionState } from '@/components/collection-state';
import { PurchaseEditor } from './purchase-editor';
import { shellQuery } from '@/domain/navigation';

export default async function NewPurchase({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const today = new Intl.DateTimeFormat('sv-SE', {
    year: 'numeric',
    month: '2-digit',
    timeZone: 'America/Fortaleza',
  }).format(new Date());
  const raw = typeof search.periodo === 'string' ? search.periodo : today;
  const period = incomePeriod.safeParse(`${raw}-01`);
  const shell = shellQuery({ ...search, periodo: raw });
  const people = await client
    .from('household_members')
    .select('id,profiles!household_members_user_id_fkey(display_name)')
    .eq('household_id', membership.household_id)
    .eq('active', true)
    .order('member_order');
  return (
    <section className="section-group stack">
      <PageHeader title="Nova compra" />
      {!period.success ? (
        <p role="alert">Competência inválida. Use o campo Período no formato MM/aaaa.</p>
      ) : people.error || people.data?.length !== 2 ? (
        <CollectionState state="error" />
      ) : (
        <PurchaseEditor
          key={period.data}
          period={period.data}
          shell={shell}
          names={[people.data[0].profiles.display_name, people.data[1].profiles.display_name]}
        />
      )}
      <Link
        className="action-link icon-action"
        href={`/app/compromissos${period.success ? `?${shell}` : ''}`}
        aria-label="Voltar às compras"
        title="Voltar às compras"
      >
        <Icon name="arrow-left" />
      </Link>
    </section>
  );
}
