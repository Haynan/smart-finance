'use client';
import type { ManualCatalog } from '@/server/manual-catalog';
import type {
  TransferKind,
  TransferLeg,
  TransferPreview,
  TransferReversalPreview,
  TransferRecord,
} from '@/domain/transfers';
import { MoneyValue } from '@/components/financial-fields';
import { PrivateLink as Link } from '@/components/private-link';
import { formatCivil } from '@/domain/dates/civil';
import { economicLabels, accountTypeLabels } from '@/components/manual-summary';
import { sourceLabels, reviewLabels } from './review-labels';
import { z } from 'zod';
import { transferPreviewSchema, transferReversalPreviewSchema } from '@/domain/transfers';

export const transferKindLabels: Record<TransferKind, string> = {
  OWN_TRANSFER: 'Transferência entre contas próprias',
  CARD_PAYMENT: 'Pagamento de fatura',
  COUPLE_SETTLEMENT: 'Acerto entre integrantes',
};
const states = {
  PENDING_COUNTERPART: 'Contraparte pendente',
  LINKED: 'Duas pontas vinculadas',
  REVERSED: 'Vínculo desfeito',
};
const warnings = {
  COUNTERPART_PENDING:
    'A contraparte ainda não foi localizada. Nenhuma entrada adicional será criada.',
  BANK_PENDING:
    'Há movimento bancário pendente. O estado bancário permanece separado da situação do vínculo.',
  PATRIMONIAL_FAMILY:
    'Você está identificando uma movimentação patrimonial da família, inclusive quando as contas têm titulares diferentes. Confira as titularidades.',
  CARD_SETTLEMENT_PENDING:
    'O vínculo identifica as duas pontas do pagamento de fatura; a quitação e as alocações permanecem separadas.',
  COUPLE_SETTLEMENT_PENDING:
    'O vínculo identifica o acerto informado; o saldo entre integrantes permanece separado.',
  CLASSIFICATION_PRESERVED:
    'Desfazer preserva a classificação registrada, os originais e todo o histórico.',
  DECLARED_MEMBERS:
    'Quem financia e quem recebe o acerto foram declarados explicitamente. A titularidade das contas não substitui essa escolha; confira os integrantes e o motivo.',
};
type Value = TransferPreview | TransferReversalPreview | TransferRecord;
export function TransferAudit({
  changes,
  catalog,
  shell,
}: {
  changes: unknown;
  catalog: ManualCatalog | null;
  shell: string;
}) {
  const parsed = z
    .object({
      before: transferPreviewSchema.nullable(),
      after: z.union([transferPreviewSchema, transferReversalPreviewSchema]),
    })
    .safeParse(changes);
  if (!parsed.success || !catalog)
    return (
      <p role="alert">
        Não foi possível ler o vínculo registrado. O histórico permanece preservado.
      </p>
    );
  const { before, after } = parsed.data;
  const transactionId = after.outgoing?.id ?? after.incoming?.id;
  const query = new URLSearchParams(shell);
  if (after.id) query.set('vinculo', after.id);
  return (
    <section className="section-group stack" data-testid="transfer-audit">
      <h3>
        {after.state === 'REVERSED'
          ? 'Desfazer vínculo preservando originais'
          : 'Identificação de uma operação bilateral'}
      </h3>
      <h4>{after.state === 'REVERSED' ? 'Antes do desfazimento' : 'Antes da identificação'}</h4>
      {before ? (
        <TransferSummary value={before} catalog={catalog} shell={shell} />
      ) : (
        <p>Movimentos sem vínculo bilateral.</p>
      )}
      <h4>{after.state === 'REVERSED' ? 'Após o desfazimento' : 'Após a identificação'}</h4>
      <TransferSummary value={after} catalog={catalog} shell={shell} />
      {transactionId && after.id && (
        <Link className="action-link" href={`/app/lancamentos/${transactionId}/vinculo?${query}`}>
          Ver operação preservada no histórico
        </Link>
      )}
    </section>
  );
}

export function TransferLegSummary({
  leg,
  catalog,
  side,
  shell = '',
}: {
  leg: TransferLeg;
  catalog: ManualCatalog;
  side: 'saída' | 'entrada';
  shell?: string;
}) {
  const member =
    catalog.members.find((person) => person.id === leg.ownerId)?.name ??
    'Integrante não disponível';
  return (
    <section className="purchase-summary section-group stack">
      <h4>
        {side === 'saída' ? 'Saída' : 'Entrada'}: {leg.description}
      </h4>
      <p>
        {formatCivil(leg.date)} · {leg.accountName} · {accountTypeLabels[leg.accountType]}
      </p>
      <p>
        Titularidade:{' '}
        {leg.ownership === 'JOINT' ? 'conjunta da família' : `individual de ${member}`}
      </p>
      <MoneyValue cents={leg.cents} />
      <p>
        Estado bancário: {leg.status === 'POSTED' ? 'Processado' : 'Pendente'} · Origem:{' '}
        {sourceLabels[leg.source]}
      </p>
      <p>
        Classificação: {economicLabels[leg.economicType]} · {reviewLabels[leg.reviewState]} · Versão{' '}
        {leg.version}
      </p>
      {leg.needsReview && <p role="alert">A origem desta ponta tem alteração a revisar.</p>}
      {leg.importUndoneAt && (
        <p role="alert">Importação desfeita. Original preservado para consulta.</p>
      )}
      <Link className="action-link" href={`/app/lancamentos/${leg.id}${shell ? `?${shell}` : ''}`}>
        Ver original da {side}
      </Link>
    </section>
  );
}

export function TransferSummary({
  value,
  catalog,
  shell = '',
}: {
  value: Value;
  catalog: ManualCatalog;
  shell?: string;
}) {
  const member = (id: string | null) =>
    catalog.members.find((person) => person.id === id)?.name ?? 'Não informado';
  return (
    <section className="section-group stack" data-testid="transfer-summary">
      <h3>{transferKindLabels[value.kind]}</h3>
      <p>{states[value.state]}</p>
      <p>
        Valor de uma operação: <MoneyValue cents={value.cents} />
      </p>
      {value.outgoing && value.incoming && (
        <p>Uma operação, duas pontas. Os valores não são somados novamente.</p>
      )}
      {value.kind === 'COUPLE_SETTLEMENT' && (
        <p>
          Quem financia o acerto: {member(value.fromMemberId)} · Quem recebe o acerto:{' '}
          {member(value.toMemberId)}
        </p>
      )}
      {value.warnings.map((warning) => (
        <p key={warning}>{warnings[warning]}</p>
      ))}
      {'needsReview' in value && value.needsReview && (
        <p role="alert">
          Origem alterada após o vínculo. Confira os dados atuais e a base aprovada; o vínculo exige
          revisão.
        </p>
      )}
      <p>Identificar esta operação não confirma quitação nem baixa o saldo entre integrantes.</p>
      <p>
        Renda adicional: <MoneyValue cents={value.incomeDelta} /> · Consumo adicional:{' '}
        <MoneyValue cents={value.consumptionDelta} />
      </p>
      <h4>Dados atuais das origens</h4>
      {value.outgoing && (
        <TransferLegSummary leg={value.outgoing} catalog={catalog} side="saída" shell={shell} />
      )}
      {value.incoming && (
        <TransferLegSummary leg={value.incoming} catalog={catalog} side="entrada" shell={shell} />
      )}
      {'outgoingBasis' in value && (
        <details className="disclosure">
          <summary>Base aprovada do vínculo</summary>
          <p>
            Memória financeira preservada na identificação da operação. Compare esta base com os
            dados atuais das origens acima.
          </p>
          {(['outgoing', 'incoming'] as const).map((side) => {
            const basis = side === 'outgoing' ? value.outgoingBasis : value.incomingBasis;
            if (!basis)
              return (
                <p key={side}>
                  {side === 'outgoing' ? 'Saída' : 'Entrada'} não localizada na base aprovada.
                </p>
              );
            const account =
              catalog.accounts.find((account) => account.id === basis.accountId)?.name ??
              (value[side]?.accountId === basis.accountId
                ? value[side]?.accountName
                : 'Conta preservada na base');
            return (
              <section key={side} className="purchase-summary section-group stack">
                <h4>{side === 'outgoing' ? 'Saída' : 'Entrada'} na base aprovada</h4>
                <p>
                  {account} · {accountTypeLabels[basis.accountType]} ·{' '}
                  {basis.direction === 'OUT' ? 'Saída' : 'Entrada'}
                </p>
                <p>
                  {formatCivil(basis.date)} · {basis.currency}
                </p>
                <MoneyValue cents={basis.cents} />
                <p>Classificação aprovada: {economicLabels[basis.economicType]}</p>
              </section>
            );
          })}
        </details>
      )}
      {value.cashEffects.length > 0 && (
        <section className="section-group stack">
          <h4>Fluxos originais preservados por conta</h4>
          <p>
            Valores dos movimentos já existentes, com seu estado bancário; identificar o vínculo não
            cria novos fluxos.
          </p>
          <ul>
            {value.cashEffects.map((effect) => (
              <li key={effect.transactionId}>
                {[value.outgoing, value.incoming].find((leg) => leg?.id === effect.transactionId)
                  ?.accountName ?? 'Conta preservada'}
                : <MoneyValue cents={effect.centsSigned} /> ·{' '}
                {effect.status === 'POSTED' ? 'Processado' : 'Pendente'}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}

export function TransferNotice({ value, href }: { value: TransferRecord; href: string }) {
  return (
    <section className="section-group stack" data-testid="transfer-notice">
      <p>
        {transferKindLabels[value.kind]} · {states[value.state]}
      </p>
      {value.needsReview && <p role="alert">Origem alterada após o vínculo. Revisão necessária.</p>}
      <Link className="action-link" href={href}>
        Revisar vínculo entre movimentos
      </Link>
    </section>
  );
}
