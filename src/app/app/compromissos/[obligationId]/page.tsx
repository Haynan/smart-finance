import { PrivateLink as Link } from '@/components/private-link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { approvalSchema } from '@/domain/money/responsibility';
import { CollectionState } from '@/components/collection-state';
import { PurchaseSummary } from '@/components/purchase-summary';
import { shellQuery } from '@/domain/navigation';

export default async function PurchaseDetail({
  params,
  searchParams,
}: {
  params: Promise<{ obligationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const { obligationId } = await params;
  if (!z.uuid().safeParse(obligationId).success) notFound();
  const [record, people] = await Promise.all([
    client
      .from('obligations_read')
      .select('snapshot')
      .eq('household_id', membership.household_id)
      .eq('id', obligationId)
      .maybeSingle(),
    client
      .from('household_members')
      .select('id,profiles!household_members_user_id_fkey(display_name)')
      .eq('household_id', membership.household_id),
  ]);
  if (!record.error && !record.data) notFound();
  const approved = approvalSchema.safeParse(record.data?.snapshot);
  const search = await searchParams;
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina) ? search.pagina : '1';
  const shell = shellQuery({
    ...search,
    periodo: approved.success ? approved.data.period.slice(0, 7) : search.periodo,
  });
  const names = approved.success
    ? (approved.data.members.map(
        (id) =>
          people.data?.find((person) => person.id === id)?.profiles.display_name ??
          'Integrante não disponível',
      ) as [string, string])
    : null;
  return (
    <section>
      <h2>Detalhe da compra</h2>
      {record.error || people.error || !approved.success || !names ? (
        <CollectionState state="error" />
      ) : (
        <PurchaseSummary approval={approved.data} names={names} />
      )}
      <Link className="action-link" href={`/app/compromissos?${shell}&pagina=${page}`}>
        Voltar às compras
      </Link>
      <Link className="action-link" href={`/app/configuracoes?tipo=commitment.create&${shell}`}>
        Histórico de compras
      </Link>
      {approved.success && (
        <Link
          className="action-link"
          href={`/app/lancamentos/novo?${shell}&obrigacao=${obligationId}`}
        >
          Registrar movimento desta compra
        </Link>
      )}
    </section>
  );
}
