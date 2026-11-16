import { formatCivil } from '@/domain/dates/civil';
import {
  effectiveDuplicateTransaction,
  type TransactionIdentity,
  type DuplicateCandidate,
  type DuplicateSide,
  type DuplicateMergePreview,
  type DuplicateMergeReversalPreview,
  duplicateSideSchema,
  duplicateMergePreviewSchema,
  duplicateMergeReversalPreviewSchema,
} from '@/domain/transaction-duplicates';
import { z } from 'zod';
import { PrivateLink as Link } from '@/components/private-link';
import type { ManualCatalog } from '@/server/manual-catalog';
import { MoneyValue } from '@/components/financial-fields';
import { ReviewOriginal } from './review-summary';
import { economicLabels } from '@/components/manual-summary';
import { reviewLabels } from './review-labels';
export const duplicateStateLabels = {
  OPEN: 'Revisão pendente',
  DISTINCT: 'Registros distintos',
  MERGED: 'Identidades mescladas',
};
export function DuplicateAudit({
  action,
  changes,
  catalog,
  query,
  entityId,
}: {
  action: string;
  changes: unknown;
  catalog: ManualCatalog | null;
  query: string;
  entityId?: string;
}) {
  if (!catalog) return <p role="alert">Não foi possível ler a decisão de identidade registrada.</p>;
  const raw = z.object({ before: z.unknown().optional(), after: z.unknown() }).safeParse(changes);
  if (!raw.success)
    return <p role="alert">Não foi possível ler a decisão de identidade registrada.</p>;
  const approval = duplicateMergePreviewSchema.safeParse(
    action === 'transaction.merge_reverse' ? raw.data.before : raw.data.after,
  );
  const reversal =
    action === 'transaction.merge_reverse'
      ? duplicateMergeReversalPreviewSchema.safeParse(raw.data.after)
      : null;
  const distinct =
    action === 'transaction.duplicate_distinct'
      ? z
          .object({
            candidateId: z.uuid(),
            version: z.number().int().positive(),
            first: duplicateSideSchema,
            second: duplicateSideSchema,
            state: z.literal('DISTINCT'),
          })
          .safeParse(raw.data.after)
      : null;
  if (
    (action === 'transaction.merge_reverse' && (!approval.success || !reversal?.success)) ||
    (action === 'transaction.merge' && !approval.success) ||
    (action === 'transaction.duplicate_distinct' && !distinct?.success)
  )
    return <p role="alert">Não foi possível ler a decisão de identidade registrada.</p>;
  const candidateId = approval.success
    ? approval.data.candidateId
    : distinct?.success
      ? distinct.data.candidateId
      : null;
  const params = new URLSearchParams(query);
  if (action !== 'transaction.duplicate_distinct' && (reversal?.success || entityId))
    params.set('mesclagem', reversal?.success ? reversal.data.id : entityId!);
  return (
    <div className="section-group stack min-w-0" data-testid="duplicate-audit">
      <h3>
        {action === 'transaction.duplicate_distinct'
          ? 'Decisão registrada: operações diferentes'
          : action === 'transaction.merge_reverse'
            ? 'Mesclagem desfeita com histórico preservado'
            : 'Mesclagem de identidades aprovada'}
      </h3>
      {approval.success && (
        <>
          <h4>Base aprovada anteriormente</h4>
          <DuplicateMergeEffect preview={approval.data} catalog={catalog} query={query} />
        </>
      )}
      {reversal?.success && (
        <>
          <h4>Dados atuais conferidos ao desfazer</h4>
          <DuplicateMergeEffect preview={reversal.data} catalog={catalog} query={query} />
        </>
      )}
      {distinct?.success && (
        <>
          <p>
            Os registros foram considerados distintos no contexto desta revisão. Confira as
            identidades atuais antes de uma nova decisão; a decisão anterior permanece auditada.
          </p>
          <DuplicateSideSummary
            side={distinct.data.first}
            catalog={catalog}
            query={query}
            label="Primeira base no momento da decisão"
          />
          <DuplicateSideSummary
            side={distinct.data.second}
            catalog={catalog}
            query={query}
            label="Segunda base no momento da decisão"
          />
        </>
      )}
      {candidateId && (
        <Link className="action-link" href={`/app/lancamentos/duplicados/${candidateId}?${params}`}>
          Ver revisão desta coincidência
        </Link>
      )}
    </div>
  );
}
export function DuplicateSideSummary({
  side,
  catalog,
  query,
  label,
}: {
  side: DuplicateSide;
  catalog: ManualCatalog;
  query: string;
  label: string;
}) {
  const effective = effectiveDuplicateTransaction(side),
    finance = side.financial;
  return (
    <div className="section-group stack min-w-0">
      <h3>{label}</h3>
      <p className="[overflow-wrap:anywhere]">{effective.description}</p>
      <p className="financial-value">
        <MoneyValue cents={effective.cents} />
      </p>
      <p>
        {formatCivil(effective.date)} · {effective.accountName}
      </p>
      <p className="status">
        {economicLabels[effective.economicType]} · {reviewLabels[effective.reviewState]} ·{' '}
        {effective.status === 'POSTED' ? 'Processado' : 'Pendente'}
      </p>
      <details className="disclosure">
        <summary>Conferir origem física preservada</summary>
        <h4>Registro físico preservado</h4>
        <ReviewOriginal row={side.transaction} catalog={catalog} />
      </details>
      <Link
        className="action-link"
        href={`/app/lancamentos/${side.transaction.id}${query ? `?${query}` : ''}`}
      >
        Ver origem física deste registro
      </Link>
      <DuplicateIdentityNotice identity={side.identity} query={query} />
      {side.effectiveTransaction && (
        <details className="disclosure">
          <summary>Conferir identidade efetiva</summary>
          <h4>Identidade efetiva</h4>
          <ReviewOriginal row={side.effectiveTransaction} catalog={catalog} />
        </details>
      )}
      <p>
        {side.source.externalRefCount} referências bancárias · {side.source.importRowCount}{' '}
        registros de arquivo associados a esta origem física.
      </p>
      {side.source.pendingRevision && <p role="alert">Alteração da origem pendente de revisão.</p>}
      {side.source.sourceMissing && (
        <p role="alert">A origem deixou de aparecer no feed; o histórico permanece preservado.</p>
      )}
      <h4>Vínculos da identidade efetiva</h4>
      {finance.periodClosed && (
        <p role="status">
          Competência encerrada. Confira o impedimento antes de alterar a identidade.
        </p>
      )}
      {!finance.obligations.length && !finance.payment && !finance.transfer && (
        <p>Sem compra, pagamento ou transferência ativa vinculada.</p>
      )}
      <ul>
        {finance.obligations.map((obligation, index) => (
          <li key={obligation.id}>
            <MoneyValue cents={obligation.cents} />
            <span> · versão {obligation.version}</span>
            <Link
              className="action-link"
              href={`/app/compromissos/${obligation.id}${query ? `?${query}` : ''}`}
            >
              Ver compra vinculada {index + 1}
            </Link>
          </li>
        ))}
      </ul>
      {finance.payment && (
        <p>
          {finance.payment.status === 'CONFIRMED' ? 'Pagamento confirmado' : 'Pagamento provisório'}{' '}
          · versão {finance.payment.version}
          <Link
            className="action-link"
            href={`/app/acerto/pagamentos/${finance.payment.id}${query ? `?${query}` : ''}`}
          >
            Ver pagamento vinculado
          </Link>
        </p>
      )}
      {finance.transfer && (
        <p>
          Operação bilateral{' '}
          {finance.transfer.state === 'LINKED' ? 'com duas pontas' : 'pendente de contraparte'}
          <Link
            className="action-link"
            href={`/app/lancamentos/${effective.id}/vinculo${query ? `?${query}` : ''}`}
          >
            Ver operação bilateral vinculada
          </Link>
        </p>
      )}
    </div>
  );
}
export function DuplicateComparison({
  candidate,
  catalog,
  query,
}: {
  candidate: DuplicateCandidate;
  catalog: ManualCatalog;
  query: string;
}) {
  return (
    <div className="section-group stack min-w-0" data-testid="duplicate-comparison">
      <h3>{duplicateStateLabels[candidate.effectiveState]}</h3>
      <p>
        {candidate.matchKind === 'ATTRIBUTES'
          ? 'Coincidência de atributos: data, valor e descrição não provam que é a mesma operação.'
          : candidate.matchKind === 'PROVIDER_ID'
            ? 'Coincidência de identificador informado pelo banco.'
            : 'Coincidência de referência informada pelo banco.'}
      </p>
      {candidate.matchedValue && (
        <p className="[overflow-wrap:anywhere]">Referência de origem: {candidate.matchedValue}</p>
      )}
      {candidate.state !== candidate.effectiveState && (
        <p role="status">
          A decisão anterior não se aplica às identidades atuais. Confira novamente as duas bases
          efetivas.
        </p>
      )}
      {candidate.decisionReason && <p>Motivo da decisão registrada: {candidate.decisionReason}</p>}
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <div data-testid="duplicate-side-first">
          <DuplicateSideSummary
            side={candidate.first}
            catalog={catalog}
            query={query}
            label="Primeiro registro"
          />
        </div>
        <div data-testid="duplicate-side-second">
          <DuplicateSideSummary
            side={candidate.second}
            catalog={catalog}
            query={query}
            label="Segundo registro"
          />
        </div>
      </div>
    </div>
  );
}
const warningLabels = {
  PREVIOUS_DISTINCT:
    'Esta mesclagem substitui uma distinção anterior. A decisão anterior e seus motivos permanecem no histórico.',
  ORIGIN_DATES_DIFFER: 'As datas das origens são diferentes.',
  ORIGIN_DESCRIPTIONS_DIFFER: 'As descrições das origens são diferentes.',
  BANK_PENDING: 'Há movimento bancário pendente; isso não confirma quitação.',
  SOURCE_REVIEW: 'Há informação de origem que exige revisão.',
  FINANCIAL_AUTHORITY_PRESERVED:
    'A classificação, os componentes e os vínculos financeiros existentes permanecem preservados.',
  CANONICAL_MANUAL:
    'A identidade ativa escolhida tem origem manual; o dado bancário associado não confirma pagamento automaticamente.',
  RESTORES_ACTIVE_SOURCE: 'A origem voltará a aparecer como identidade ativa após desfazer.',
};
export function DuplicateMergeEffect({
  preview,
  catalog,
  query,
}: {
  preview: DuplicateMergePreview | DuplicateMergeReversalPreview;
  catalog: ManualCatalog;
  query: string;
}) {
  const merge = 'first' in preview;
  const first = merge ? preview.first : preview.canonical,
    second = merge ? preview.second : preview.shadow;
  const canonical = merge
    ? [first, second]
        .map(effectiveDuplicateTransaction)
        .find((row) => row.id === preview.canonicalId)
    : preview.canonical.transaction;
  return (
    <div className="section-group stack min-w-0" data-testid="duplicate-effect">
      <h3>{merge ? 'Efeito proposto da mesclagem' : 'Efeito proposto do desfazimento'}</h3>
      <p>
        Identidades ativas: {preview.activeCountBefore} → {preview.activeCountAfter}
      </p>
      {canonical && (
        <p>
          Identidade ativa {merge ? 'escolhida' : 'preservada'}: {canonical.description} ·{' '}
          {canonical.accountName}
        </p>
      )}
      {merge && canonical && (
        <div>
          <p>
            Classificação ativa após mesclar: {economicLabels[canonical.economicType]} ·{' '}
            {reviewLabels[canonical.reviewState]}
          </p>
          <p>
            Categoria ativa:{' '}
            {catalog.categories.find((category) => category.id === canonical.categoryId)?.name ??
              'Sem categoria / revisar'}
          </p>
          <p>
            Responsável operacional ativo:{' '}
            {catalog.members.find((member) => member.id === canonical.operatorId)?.name ??
              'Não informado'}
          </p>
        </div>
      )}
      {merge && preview.hiddenCash && (
        <p>
          Fluxo que deixará de aparecer como uma segunda identidade ativa:{' '}
          <MoneyValue cents={preview.hiddenCash.centsSigned} /> ·{' '}
          {preview.hiddenCash.status === 'POSTED' ? 'Processado' : 'Pendente'}. O movimento físico
          permanece no histórico.
        </p>
      )}
      {merge && (
        <p>
          {preview.affectedCandidates.length} coincidências equivalentes serão consideradas na
          decisão, conforme a prévia.
        </p>
      )}
      {!merge && preview.dependencies.length > 0 && (
        <p>
          {preview.dependencies.length} dependências financeiras atuais conferidas. Alterações
          posteriores compatíveis permanecem preservadas.
        </p>
      )}
      {preview.warnings.map((warning) => (
        <p key={warning}>{warningLabels[warning]}</p>
      ))}
      {preview.blocked && <p role="alert">Ação bloqueada: {preview.blocked.reason}</p>}
      <p>
        Esta ação não confirma pagamento. Os originais e vínculos físicos permanecem preservados;
        nenhuma contribuição é presumida.
      </p>
      <div className="grid min-w-0 gap-4 lg:grid-cols-2">
        <DuplicateSideSummary
          side={first}
          catalog={catalog}
          query={query}
          label={merge ? 'Primeira base revisada' : 'Identidade canônica atual'}
        />
        <DuplicateSideSummary
          side={second}
          catalog={catalog}
          query={query}
          label={merge ? 'Segunda base revisada' : 'Origem associada atual'}
        />
      </div>
    </div>
  );
}
export function DuplicateIdentityNotice({
  identity,
  query,
}: {
  identity: TransactionIdentity;
  query: string;
}) {
  if (identity.transactionId === identity.canonicalId) return null;
  return (
    <div className="section-group stack min-w-0" data-testid="identity-history">
      <p role="status">
        Origem histórica associada a outra identidade. Esta página é somente leitura; o registro
        físico e seus vínculos permanecem preservados.
      </p>
      <Link
        className="action-link"
        href={`/app/lancamentos/${identity.canonicalId}${query ? `?${query}` : ''}`}
      >
        Ver identidade ativa deste movimento
      </Link>
    </div>
  );
}
