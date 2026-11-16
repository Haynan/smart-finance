import type { z } from 'zod';
import { manualEntrySchema } from '@/domain/manual-entry';
import type { ManualCatalog } from '@/server/manual-catalog';
import { formatCivil } from '@/domain/dates/civil';
import { MoneyValue } from './financial-fields';

export const accountTypeLabels = {
  BANK: 'Conta bancária',
  CASH: 'Dinheiro em espécie',
  CREDIT_CARD: 'Cartão de crédito',
};
export const categoryKindLabels = {
  INCOME: 'Renda',
  CONSUMPTION: 'Consumo',
  FINANCING: 'Financiamento',
  UNDECOMPOSED: 'Prestação contratual não decomposta',
};
export const economicLabels = {
  UNCLASSIFIED: 'Não classificado',
  INCOME: 'Renda',
  EXPENSE: 'Despesa',
  OWN_TRANSFER: 'Transferência entre contas próprias',
  CARD_PAYMENT: 'Pagamento de fatura',
  COUPLE_SETTLEMENT: 'Acerto entre integrantes',
  LOAN_RECEIPT: 'Entrada de empréstimo',
  LOAN_REPAYMENT: 'Devolução de principal',
  REFUND: 'Estorno / devolução',
  FEE: 'Encargo',
};
export function ManualSummary({
  entry,
  catalog,
  status = 'PENDING',
}: {
  entry: z.infer<typeof manualEntrySchema>;
  catalog: ManualCatalog;
  status?: 'PENDING' | 'POSTED';
}) {
  const account = catalog.accounts.find((a) => a.id === entry.accountId);
  const category = catalog.categories.find((c) => c.id === entry.categoryId);
  const person = (id: string | null) =>
    catalog.members.find((m) => m.id === id)?.name ?? 'Não informado';
  return (
    <div className="purchase-summary section-group stack" data-testid="manual-summary">
      <h3>{entry.description}</h3>
      <dl>
        <dt>Valor do movimento</dt>
        <dd className="financial-value">
          <MoneyValue cents={entry.cents} />
        </dd>
        <dt>Data de caixa</dt>
        <dd>{formatCivil(entry.date)}</dd>
        <dt>Direção</dt>
        <dd>{entry.direction === 'OUT' ? 'Saída' : 'Entrada'}</dd>
        <dt>Tipo econômico</dt>
        <dd>{economicLabels[entry.economicType]}</dd>
        <dt>Conta</dt>
        <dd>{account?.name ?? 'Não disponível'}</dd>
        <dt>Titularidade</dt>
        <dd>{account?.ownership === 'JOINT' ? 'Conjunta' : person(account?.ownerId ?? null)}</dd>
        <dt>Pagador relatado</dt>
        <dd>
          {account?.type === 'CREDIT_CARD'
            ? 'Cartão: sem desembolso confirmado'
            : person(entry.payerId)}
        </dd>
        <dt>Responsável operacional</dt>
        <dd>{person(entry.operatorId)}</dd>
        <dt>Categoria</dt>
        <dd>
          {category
            ? `${category.name}${category.archived ? ' (arquivada)' : ''}`
            : 'Sem categoria / revisar'}
        </dd>
        <dt>Estado do movimento</dt>
        <dd>{status === 'PENDING' ? 'Pendente' : 'Processado'}</dd>
      </dl>
      <p>Registrar movimento não confirma pagamento nem altera a responsabilidade financeira.</p>
      {!entry.obligationId && (
        <p>
          Sem compra vinculada. O movimento não adiciona consumo gerencial; registre a compra e sua
          responsabilidade em Compromissos.
        </p>
      )}
    </div>
  );
}
