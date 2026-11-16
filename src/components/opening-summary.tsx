import type { z } from 'zod';
import type { openingPayloadSchema, OpeningBalance } from '@/domain/money/opening';
import { formatCivil } from '@/domain/dates/civil';
import { MoneyValue } from './financial-fields';

export function OpeningSummary({
  value,
  names,
  status,
  preview = false,
}: {
  value: z.infer<typeof openingPayloadSchema>;
  names: [string, string];
  status: OpeningBalance['status'];
  preview?: boolean;
}) {
  return (
    <div className="purchase-summary section-group stack" data-testid="opening-summary">
      <h3>
        {preview
          ? 'Efeito proposto do saldo inicial'
          : status === 'PENDING'
            ? 'Saldo inicial aguardando aceite'
            : status === 'CONFIRMED'
              ? 'Saldo inicial confirmado'
              : 'Saldo inicial revertido'}
      </h3>
      <p>
        Saldo anterior referente a {formatCivil(value.date)}, sem criar caixa, renda ou consumo.
      </p>
      <dl className="purchase-totals summary-grid">
        {value.credits.map((cents, index) => (
          <div key={index}>
            <dt>
              {status === 'REVERSED' ? 'Crédito original' : 'Crédito inicial'} de {names[index]}
            </dt>
            <dd className="financial-value">
              <MoneyValue cents={cents} />
            </dd>
          </div>
        ))}
      </dl>
      <p>Positivo: a receber. Negativo: a reembolsar.</p>
      {status === 'PENDING' && (
        <p>O outro integrante precisa aceitar. A proposta não altera o saldo confirmado.</p>
      )}
      {status === 'REVERSED' && (
        <p>Acordo original preservado e efeito confirmado anulado pela reversão.</p>
      )}
    </div>
  );
}
