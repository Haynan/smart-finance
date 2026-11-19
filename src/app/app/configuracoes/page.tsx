import { Button } from '@/components/ui/button';
import { PrivateLink as Link } from '@/components/private-link';
import { redirect } from 'next/navigation';
import { privatePage } from '@/server/auth/access';
import { auditActions, auditHref, auditQuery } from '@/domain/audit';
import { AuditHistory } from '@/components/audit-history';
import { CollectionState } from '@/components/collection-state';
import { VisibilityField } from '@/components/privacy';
import { PageHeader, ContentPanel } from '@/components/page-layout';
import { Icon } from '@/components/ui/icon';

export default async function Settings({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { client, membership } = await privatePage();
  const query = auditQuery(await searchParams);
  let request = client
    .from('audit_events')
    .select('id,action,reason,created_at,reverses', { count: 'exact' })
    .eq('household_id', membership.household_id);
  if (query.action) request = request.eq('action', query.action);
  const { data, error, count } = await request
    .order('created_at', { ascending: query.ascending })
    .order('id', { ascending: query.ascending })
    .range((query.page - 1) * 5, query.page * 5 - 1);
  if (!error && count !== null && query.page > Math.max(1, Math.ceil(count / 5)))
    redirect(auditHref(query, Math.max(1, Math.ceil(count / 5))));
  const shell = [...new URLSearchParams(query.shell)].filter(([name]) => name !== 'ocultar');
  return (
    <section className="stack">
      <PageHeader
        title="Histórico de alterações"
        description="Toda a família, em todos os períodos."
      />
      <nav aria-label="Seções de configuração" className="flex flex-wrap gap-4">
        <Link
          className="action-link text-sm"
          aria-label="Regras locais de classificação"
          title="Regras locais de classificação"
          href={`/app/configuracoes/regras${query.shell ? `?${query.shell}` : ''}`}
        >
          Regras
        </Link>
        <Link
          className="action-link text-sm"
          aria-label="Conexões bancárias"
          title="Conexões bancárias"
          href={`/app/configuracoes/conexoes${query.shell ? `?${query.shell}` : ''}`}
        >
          Conexões
        </Link>
        <Link
          className="action-link text-sm"
          aria-label="Rendas por competência"
          title="Rendas por competência"
          href={`/app/configuracoes/rendas${query.shell ? `?${query.shell}` : ''}`}
        >
          Rendas
        </Link>
        <Link
          className="action-link text-sm"
          aria-label="Segurança da conta"
          title="Segurança da conta"
          href="/settings/security"
        >
          Segurança
        </Link>
        {membership.role === 'owner' && (
          <Link
            className="action-link text-sm"
            href={`/app/configuracoes/operacao${query.shell ? `?${query.shell}` : ''}`}
          >
            Operação
          </Link>
        )}
      </nav>
      <ContentPanel flush>
        <form method="get" className="history-filters">
          <VisibilityField />
          {shell.map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <input type="hidden" name="pagina" value="1" />
          <label>
            Tipo de alteração
            <select name="tipo" defaultValue={query.action}>
              <option value="">Todas</option>
              {Object.entries(auditActions).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Ordenação
            <select name="ordem" defaultValue={query.ascending ? 'asc' : 'desc'}>
              <option value="desc">Mais recentes primeiro</option>
              <option value="asc">Mais antigas primeiro</option>
            </select>
          </label>
          <Button
            type="submit"
            size="icon"
            aria-label="Filtrar histórico"
            title="Filtrar histórico"
          >
            <Icon name="filter" />
          </Button>
        </form>
        {error || count === null || data === null ? (
          <>
            <CollectionState state="error" />
            <Button
              asChild
              variant="outline"
              size="icon"
              aria-label="Tentar novamente"
              title="Tentar novamente"
            >
              <Link href={auditHref(query, query.page)}>
                <Icon name="refresh" />
              </Link>
            </Button>
          </>
        ) : (
          <AuditHistory
            rows={data}
            page={query.page}
            total={count}
            previousHref={query.page > 1 ? auditHref(query, query.page - 1) : null}
            nextHref={query.page * 5 < count ? auditHref(query, query.page + 1) : null}
            returnHref={auditHref(query, query.page)}
          />
        )}
      </ContentPanel>
    </section>
  );
}
