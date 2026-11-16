import {
  rulePayloadSchema,
  ruleUndoPreviewSchema,
  type RulePayload,
  type RuleApplication,
} from '@/domain/classification-rules';
import { z } from 'zod';
import { reviewLabels } from '../../lancamentos/review-labels';
import { PrivateLink as Link } from '@/components/private-link';
import { formatBRL } from '@/domain/money/format';
import { RuleUndoControl } from './rule-controls';
import type { ManualCatalog } from '@/server/manual-catalog';
import { MoneyValue } from '@/components/financial-fields';
import { economicLabels } from '@/components/manual-summary';
import { responsibilityLabels } from '@/components/purchase-summary';
export function RuleSummary({ rule, catalog }: { rule: RulePayload; catalog: ManualCatalog }) {
  const criteria = rule.criteria,
    classification = rule.classification;
  return (
    <div className="purchase-summary section-group stack" data-testid="rule-summary">
      <h3>{rule.name}</h3>
      <p>Prioridade {rule.priority}</p>
      <p>
        {rule.mode === 'AUTO'
          ? 'Automática para novos registros elegíveis'
          : 'Sugestão para revisar'}
      </p>
      <h4>Classificação proposta</h4>
      <p>
        {economicLabels[classification.economicType]} · Categoria:{' '}
        {catalog.categories.find((category) => category.id === classification.categoryId)?.name ??
          'Sem categoria / revisar'}
      </p>
      <p>
        Responsável operacional:{' '}
        {catalog.members.find((member) => member.id === classification.operatorId)?.name ??
          'Não informado'}
      </p>
      {classification.policy && (
        <>
          <p>Responsabilidade: {responsibilityLabels[classification.policy.mode]}</p>
          {classification.policy.mode === 'CUSTOM_PERCENT' && (
            <p>
              Percentuais:{' '}
              {classification.policy.points
                .map((points) => `${formatBRL(points).replace(/^R\$\s*/, '')}%`)
                .join(' / ')}
              .
            </p>
          )}
          {classification.policy.mode === 'CUSTOM_AMOUNT' && (
            <p>
              {catalog.members[0].name}: <MoneyValue cents={classification.policy.amounts[0]} /> ·{' '}
              {catalog.members[1].name}: <MoneyValue cents={classification.policy.amounts[1]} />
            </p>
          )}
        </>
      )}
      {rule.mode === 'AUTO' && ['EXPENSE', 'FEE'].includes(classification.economicType) && (
        <p>
          Competência pelo mês do movimento e vencimento pela data do movimento, conforme seu aceite
          explícito.
        </p>
      )}
      <h4>Todos os critérios devem corresponder</h4>
      <ul>
        {criteria.description && <li>Descrição contém: {criteria.description}</li>}
        {criteria.accountId && (
          <li>
            Conta:{' '}
            {catalog.accounts.find((account) => account.id === criteria.accountId)?.name ??
              'Conta indisponível'}
          </li>
        )}
        {criteria.counterpartyTransactionId && (
          <li>Mesma contraparte identificada no lançamento de origem.</li>
        )}
        {criteria.minCents !== null && (
          <li>
            Valor mínimo: <MoneyValue cents={criteria.minCents} />
          </li>
        )}
        {criteria.maxCents !== null && (
          <li>
            Valor máximo: <MoneyValue cents={criteria.maxCents} />
          </li>
        )}
      </ul>
      <details className="disclosure">
        <summary>Como funciona</summary>
        <p>Maior prioridade prevalece; empate exige revisão.</p>
        <p>
          Salvar ou editar esta regra não altera lançamentos existentes. A regra não confirma
          pagamento nem substitui classificação já confirmada.
        </p>
      </details>
    </div>
  );
}
export function RuleApplicationNotice({
  application,
  catalog,
  shell,
  detailHref,
  detailed = false,
  readOnly = false,
}: {
  application: RuleApplication;
  catalog: ManualCatalog;
  shell: string;
  detailHref?: string;
  detailed?: boolean;
  readOnly?: boolean;
}) {
  const rule = application.ruleSnapshot;
  const reasons = {
    SUGGESTION: 'Sugestão aguardando sua revisão.',
    TIE: 'Empate entre regras. Classifique manualmente ou ajuste as prioridades; nenhuma regra foi escolhida automaticamente.',
    INCOME_REQUIRED:
      'A origem não tinha rendas suficientes para aprovar o rateio. Confirme as rendas antes de revisar a aplicação.',
    INVALID_ACTION:
      'A classificação proposta não pôde ser aplicada com segurança. Revise os critérios e a composição.',
    ORIGIN_REVIEW:
      'A origem tem uma divergência financeira pendente. A base aprovada permanece preservada.',
    APPLIED: 'Classificação aplicada sem confirmar pagamento.',
  };
  return (
    <div data-testid="rule-application">
      <p>
        {application.state === 'UNDONE'
          ? 'Aplicação da regra desfeita. Histórico preservado.'
          : application.state === 'APPLIED'
            ? 'Classificação por regra aplicada.'
            : 'Revisão de regra pendente.'}
      </p>
      {rule && (
        <p>
          {rule.name} · versão {application.ruleVersion} ·{' '}
          {rule.mode === 'AUTO' ? 'modo automático' : 'modo sugestão'}
        </p>
      )}
      {application.state !== 'UNDONE' && (
        <p role={application.reasonCode === 'TIE' ? 'alert' : 'status'}>
          {reasons[application.reasonCode]}
        </p>
      )}
      {application.reasonCode === 'TIE' && (
        <ul>
          {application.candidates.map((candidate) => (
            <li key={candidate.id}>
              <Link
                className="action-link"
                href={`/app/configuracoes/regras/${candidate.id}?${shell}`}
              >
                {candidate.name} · prioridade {candidate.priority}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {detailHref && (
        <Link className="action-link" href={detailHref}>
          Ver regra e revisão deste movimento
        </Link>
      )}
      {detailed && rule && (
        <details className="disclosure">
          <summary>Ver regra utilizada nesta versão</summary>
          <RuleSummary rule={rule} catalog={catalog} />
        </details>
      )}
      {detailed && !readOnly && application.state === 'APPLIED' && (
        <RuleUndoControl application={application} catalog={catalog} />
      )}
      {detailed && application.state === 'UNDONE' && application.generatedObligationId && (
        <Link
          className="action-link"
          href={`/app/compromissos/${application.generatedObligationId}?${shell}`}
        >
          Ver compra preservada no histórico
        </Link>
      )}
    </div>
  );
}
export function RuleAudit({
  action,
  changes,
  catalog,
  shell,
}: {
  action: string;
  changes: unknown;
  catalog: ManualCatalog | null;
  shell: string;
}) {
  const parsed = z
    .object({
      before: z.unknown().optional(),
      after: z.unknown(),
      cancelledObligationId: z.uuid().nullable().optional(),
    })
    .safeParse(changes);
  if (!parsed.success || !catalog)
    return <p role="alert">Não foi possível ler esta alteração de regra.</p>;
  const data = parsed.data;
  if (action === 'classification_rule.save') {
    const after = rulePayloadSchema.safeParse(data.after),
      rawBefore = z.record(z.string(), z.unknown()).safeParse(data.before);
    const before = rawBefore.success
      ? rulePayloadSchema.safeParse({
          name: rawBefore.data.name,
          priority: rawBefore.data.priority,
          mode: rawBefore.data.mode,
          criteria: rawBefore.data.criteria,
          classification: rawBefore.data.classification,
          dateBasisConfirmed:
            rawBefore.data.date_basis_confirmed ?? rawBefore.data.dateBasisConfirmed,
        })
      : null;
    return after.success ? (
      <section className="section-group stack" data-testid="rule-audit">
        {before?.success && (
          <>
            <h3>Antes da alteração</h3>
            <RuleSummary rule={before.data} catalog={catalog} />
          </>
        )}
        <h3>Configuração salva</h3>
        <RuleSummary rule={after.data} catalog={catalog} />
      </section>
    ) : (
      <p role="alert">Não foi possível ler a configuração salva.</p>
    );
  }
  if (action === 'classification_rule.active') {
    const before = z.object({ active: z.boolean() }).safeParse(data.before),
      after = z.object({ active: z.boolean() }).safeParse(data.after);
    return before.success && after.success ? (
      <section className="section-group stack" data-testid="rule-audit">
        <p>
          Estado anterior: {before.data.active ? 'Ativa' : 'Desligada'} · Estado após:{' '}
          {after.data.active ? 'Ativa' : 'Desligada'}
        </p>
        <p>
          O histórico e as classificações anteriores foram preservados. Reativar não reaplica a
          regra ao histórico.
        </p>
      </section>
    ) : (
      <p role="alert">Não foi possível ler a ativação da regra.</p>
    );
  }
  if (action === 'classification_rule.apply') {
    const after = z
      .object({ ids: z.array(z.uuid()).min(1).max(50), ruleVersion: z.number().int().positive() })
      .safeParse(data.after);
    return after.success ? (
      <section className="section-group stack" data-testid="rule-audit">
        <p>
          Aplicação explícita da regra na versão {after.data.ruleVersion} a {after.data.ids.length}{' '}
          registros selecionados, sem confirmar pagamentos.
        </p>
        <ul>
          {after.data.ids.map((id, index) => (
            <li key={id}>
              <Link className="action-link" href={`/app/lancamentos/${id}?${shell}`}>
                Ver lançamento {index + 1}
              </Link>
            </li>
          ))}
        </ul>
      </section>
    ) : (
      <p role="alert">Não foi possível ler os lançamentos desta aplicação.</p>
    );
  }
  if (action === 'classification_rule.undo') {
    const before = ruleUndoPreviewSchema.shape.before.safeParse(data.before),
      after = ruleUndoPreviewSchema.shape.after.safeParse(data.after);
    const category = (id: string | null) =>
        catalog.categories.find((item) => item.id === id)?.name ?? 'Sem categoria',
      operator = (id: string | null) =>
        catalog.members.find((item) => item.id === id)?.name ?? 'Não informado';
    return before.success && after.success ? (
      <section className="section-group stack" data-testid="rule-audit">
        <p>
          Antes: {economicLabels[before.data.economicType]} ·{' '}
          {reviewLabels[before.data.reviewState]}
        </p>
        <p>
          Depois: {economicLabels[after.data.economicType]} · {reviewLabels[after.data.reviewState]}
        </p>
        <p>
          Categoria anterior: {category(before.data.categoryId)} · após:{' '}
          {category(after.data.categoryId)}
        </p>
        <p>
          Responsável operacional anterior: {operator(before.data.operatorId)} · após:{' '}
          {operator(after.data.operatorId)}
        </p>
        {data.cancelledObligationId && (
          <Link
            className="action-link"
            href={`/app/compromissos/${data.cancelledObligationId}?${shell}`}
          >
            Ver compra preservada no histórico
          </Link>
        )}
        <p>
          Classificação desfeita com histórico preservado. Nenhum pagamento foi apagado ou
          confirmado.
        </p>
      </section>
    ) : (
      <p role="alert">Não foi possível ler o desfazimento da regra.</p>
    );
  }
  return <p>Alteração de regra registrada.</p>;
}
