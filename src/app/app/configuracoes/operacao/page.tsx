import { redirect } from 'next/navigation';
import { CollectionState } from '@/components/collection-state';
import { PageHeader } from '@/components/page-layout';
import { PrivateLink } from '@/components/private-link';
import { shellQuery } from '@/domain/navigation';
import { operationalPageSize, operationalStatusSchema } from '@/domain/operations';
import { privatePage } from '@/server/auth/access';
import { parseResult } from '@/server/commands/result';
import { OperationsPanel, operationsHref } from './operations-panel';

export default async function OperationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const search = await searchParams;
  const shell = shellQuery(search);
  const settings = `/app/configuracoes${shell ? `?${shell}` : ''}`;
  if (membership.role !== 'owner') redirect(settings);
  const page =
    typeof search.pagina === 'string' && /^[1-9]\d{0,4}$/.test(search.pagina)
      ? Number(search.pagina)
      : 1;
  const response = await client.rpc('read_operational_status', { p_page: page });
  const result = parseResult(response.error ? null : response.data, operationalStatusSchema);
  const data = result.ok && result.data.jobs.page === page ? result.data : null;
  const last = data ? Math.max(1, Math.ceil(data.jobs.total / operationalPageSize)) : page;
  if (page > last) redirect(operationsHref(shell, last));
  return (
    <section className="stack">
      <PageHeader
        title="Painel técnico"
        actions={
          <PrivateLink className="action-link" href={settings}>
            Voltar às configurações
          </PrivateLink>
        }
      />
      {data ? <OperationsPanel data={data} shell={shell} /> : <CollectionState state="error" />}
    </section>
  );
}
