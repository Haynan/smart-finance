import { notFound } from 'next/navigation';
import { z } from 'zod';
import { privatePage } from '@/server/auth/access';
import { readManualCatalog } from '@/server/manual-catalog';
import { readDuplicateCandidate, readDuplicateMerge } from '@/server/transaction-duplicates';
import { shellQuery } from '@/domain/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { CollectionState } from '@/components/collection-state';
import { DuplicateEditor } from '../../duplicate-editor';
export default async function DuplicateDetail({
  params,
  searchParams,
}: {
  params: Promise<{ candidateId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    { candidateId } = await params;
  if (!z.uuid().safeParse(candidateId).success) notFound();
  const search = await searchParams;
  const [candidate, catalog] = await Promise.all([
    readDuplicateCandidate(client, membership.household_id, candidateId),
    readManualCatalog(client, membership.household_id),
  ]);
  if (!candidate) notFound();
  const requested =
    typeof search.mesclagem === 'string' && z.uuid().safeParse(search.mesclagem).success
      ? search.mesclagem
      : null;
  const mergeId = requested ?? candidate.mergeId;
  const merge = mergeId ? await readDuplicateMerge(client, membership.household_id, mergeId) : null;
  if (requested && (!merge || merge.candidateId !== candidateId)) notFound();
  const query = new URLSearchParams(shellQuery(search));
  for (const key of [
    'pagina',
    'busca',
    'conta',
    'origem',
    'bancario',
    'revisao',
    'responsabilidade',
    'regra',
    'estado',
    'lancamento',
    'duplicadosPagina',
  ])
    if (typeof search[key] === 'string') query.set(key, search[key]);
  return (
    <section className="section-group stack">
      <h2 className="page-title">Comparar possíveis duplicados</h2>
      <p>
        Confira o registro físico, a identidade efetiva e os vínculos de cada lado. Nenhum registro
        será apagado.
      </p>
      {!catalog || (mergeId && !merge) ? (
        <CollectionState state="error" />
      ) : (
        <DuplicateEditor
          key={candidateId}
          candidate={candidate}
          merge={merge}
          catalog={catalog}
          query={query.toString()}
        />
      )}
      <Link className="action-link" href={`/app/lancamentos/duplicados?${query}`}>
        Voltar à revisão de duplicados
      </Link>
      <Link className="action-link" href={`/app/lancamentos?${query}`}>
        Voltar aos lançamentos filtrados
      </Link>
    </section>
  );
}
