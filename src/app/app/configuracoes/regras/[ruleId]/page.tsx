import { Icon } from '@/components/ui/icon';
import { PageHeader } from '@/components/page-layout';
import { z } from 'zod';
import { notFound } from 'next/navigation';
import { PrivateLink as Link } from '@/components/private-link';
import { privatePage } from '@/server/auth/access';
import { readClassificationRule } from '@/server/classification-rules';
import { readManualCatalog } from '@/server/manual-catalog';
import { shellQuery } from '@/domain/navigation';
import { CollectionState } from '@/components/collection-state';
import { RuleSummary } from '../rule-summary';
import { RuleActiveControl } from '../rule-controls';
export default async function RuleDetail({
  params,
  searchParams,
}: {
  params: Promise<{ ruleId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage(),
    { ruleId } = await params,
    shell = shellQuery(await searchParams);
  if (!z.uuid().safeParse(ruleId).success) notFound();
  const [catalog, rule] = await Promise.all([
    readManualCatalog(client, membership.household_id),
    readClassificationRule(client, membership.household_id, ruleId),
  ]);
  return (
    <section className="section-group stack">
      <PageHeader title="Detalhe da regra" />
      {!catalog || !rule ? (
        <CollectionState state="error" />
      ) : (
        <>
          <RuleSummary rule={rule} catalog={catalog} />
          <p>
            {rule.active ? 'Ativa' : 'Desligada'} · Versão {rule.version}
          </p>
          <Link
            className="action-link icon-action"
            href={`/app/configuracoes/regras/${rule.id}/editar?${shell}`}
            aria-label="Editar regra"
            title="Editar regra"
          >
            <Icon name="edit" />
          </Link>
          <RuleActiveControl key={`${rule.id}:${rule.version}`} rule={rule} />
          <p>
            A aplicação ao histórico é uma ação separada: selecione os lançamentos e confira a
            prévia. Registros já confirmados permanecem preservados.
          </p>
          {rule.active && (
            <Link className="action-link" href={`/app/lancamentos?${shell}&regra=${rule.id}`}>
              Aplicar explicitamente a lançamentos existentes
            </Link>
          )}
          <Link
            className="action-link"
            href={`/app/configuracoes?tipo=classification_rule.save&${shell}`}
          >
            Histórico das regras
          </Link>
        </>
      )}
      <Link
        className="action-link icon-action"
        href={`/app/configuracoes/regras?${shell}`}
        aria-label="Voltar às regras"
        title="Voltar às regras"
      >
        <Icon name="arrow-left" />
      </Link>
    </section>
  );
}
