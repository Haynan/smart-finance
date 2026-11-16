import { PrivateLink as Link } from '@/components/private-link';
import { formatCivil } from '@/domain/dates/civil';
import { MoneyValue } from '@/components/financial-fields';
import type { TransactionIdentityDetail } from '@/domain/transaction-duplicates';

export function AssociatedOriginSummary({
  origin,
  query,
}: {
  origin: TransactionIdentityDetail;
  query: string;
}) {
  return (
    <li>
      <h4>{origin.transaction.description}</h4>
      <p>
        {formatCivil(origin.transaction.date)} · {origin.transaction.accountName} ·{' '}
        {origin.transaction.source} ·{' '}
        {origin.identity.transactionId === origin.identity.canonicalId
          ? 'Identidade ativa'
          : 'Origem histórica somente leitura'}
      </p>
      <MoneyValue cents={origin.transaction.cents} />
      <Link className="action-link" href={`/app/lancamentos/${origin.transaction.id}?${query}`}>
        Ver origem preservada
      </Link>
    </li>
  );
}
