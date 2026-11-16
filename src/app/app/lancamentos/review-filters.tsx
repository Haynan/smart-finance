import type { ReviewFilters } from '@/domain/transaction-review';
import type { ManualCatalog } from '@/server/manual-catalog';
import { VisibilityField } from '@/components/privacy';
import { PrivateLink as Link } from '@/components/private-link';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';

export function ReviewFilterForm({
  filters,
  catalog,
  perspective,
  ruleId,
  clearHref,
}: {
  filters: ReviewFilters;
  catalog: ManualCatalog;
  perspective: string;
  ruleId?: string;
  clearHref?: string;
}) {
  const secondaryCount = [
    filters.accountId,
    filters.source,
    filters.bankStatus,
    filters.responsibility,
  ].filter(Boolean).length;
  return (
    <form
      method="get"
      action="/app/lancamentos"
      className="collection-toolbar"
      aria-label="Filtrar lançamentos"
    >
      <input type="hidden" name="periodo" value={filters.period.slice(0, 7)} />
      <input type="hidden" name="perspectiva" value={perspective} />
      <VisibilityField />
      {ruleId && <input type="hidden" name="regra" value={ruleId} />}
      <label>
        Buscar descrição
        <input name="busca" maxLength={100} defaultValue={filters.search} />
      </label>
      <label>
        Revisão
        <select name="revisao" defaultValue={filters.reviewState ?? ''}>
          <option value="">Todas as revisões</option>
          <option value="UNREVIEWED">Não revisado</option>
          <option value="CONFIRMED">Classificação confirmada</option>
          <option value="NEEDS_REVIEW">Alteração da origem a revisar</option>
        </select>
      </label>
      <Button type="submit" size="icon" aria-label="Aplicar filtros" title="Aplicar filtros">
        <Icon name="filter" />
      </Button>
      <details className="disclosure">
        <summary>Mais filtros{secondaryCount ? ` (${secondaryCount} ativos)` : ''}</summary>
        <div className="form-fields">
          <label>
            Conta
            <select name="conta" defaultValue={filters.accountId ?? ''}>
              <option value="">Todas as contas</option>
              {catalog.accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Origem
            <select name="origem" defaultValue={filters.source ?? ''}>
              <option value="">Todas as origens</option>
              <option value="MANUAL">Manual</option>
              <option value="PLUGGY">Conexão bancária</option>
              <option value="CSV">Arquivo CSV</option>
              <option value="OFX">Arquivo OFX</option>
            </select>
          </label>
          <label>
            Estado bancário
            <select name="bancario" defaultValue={filters.bankStatus ?? ''}>
              <option value="">Todos os estados</option>
              <option value="PENDING">Pendente</option>
              <option value="POSTED">Processado</option>
            </select>
          </label>
          <label>
            Responsabilidade financeira
            <select name="responsabilidade" defaultValue={filters.responsibility ?? ''}>
              <option value="">Todas as responsabilidades</option>
              <option value="UNASSIGNED">Sem rateio aprovado</option>
              <option value="PERSONAL_A">Pessoal de {catalog.members[0].name}</option>
              <option value="PERSONAL_B">Pessoal de {catalog.members[1].name}</option>
              <option value="SHARED">Compartilhada</option>
              <option value="MIXED">Responsabilidade mista por componentes</option>
            </select>
          </label>
          {clearHref && (
            <Button
              asChild
              variant="outline"
              size="icon"
              aria-label="Limpar filtros de revisão"
              title="Limpar filtros de revisão"
            >
              <Link href={clearHref}>
                <Icon name="x" />
              </Link>
            </Button>
          )}
        </div>
      </details>
    </form>
  );
}
