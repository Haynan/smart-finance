'use client';

import { useContext } from 'react';
import { MoneyValue } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { formatCivil } from '@/domain/dates/civil';
import type { MonthlyPlan } from '@/domain/monthly-plan';

function formatPercentage(points: string) {
  const value = BigInt(points);
  return `${(value / 100n).toLocaleString('pt-BR')},${String(value % 100n).padStart(2, '0')}%`;
}

export function MonthlyCashSummary({
  plan,
}: {
  plan: Pick<MonthlyPlan, 'cash' | 'confirmedIncomeCents' | 'expectedIncomeCents'>;
}) {
  const hidden = useContext(HiddenValues);
  const { cash, confirmedIncomeCents, expectedIncomeCents } = plan;
  return (
    <div className="stack">
      <dl className="summary-grid">
        <div>
          <dt>Saldo conhecido</dt>
          <dd>
            <MoneyValue cents={cash.knownBalanceCents} />
          </dd>
        </div>
        <div>
          <dt>Cobertura de saldos</dt>
          <dd>
            {cash.knownAccounts} de {cash.totalAccounts} contas de dinheiro
          </dd>
        </div>
        {cash.balanceDate && (
          <div>
            <dt>Referência dos saldos</dt>
            <dd>{formatCivil(cash.balanceDate)}</dd>
          </div>
        )}
        <div>
          <dt>Receitas previstas no mês</dt>
          <dd>
            <MoneyValue cents={expectedIncomeCents} />
          </dd>
        </div>
        <div>
          <dt>Saídas conhecidas</dt>
          <dd>
            <MoneyValue cents={cash.knownDueCents} />
          </dd>
        </div>
        <div>
          <dt>Saídas estimadas</dt>
          <dd>
            <MoneyValue cents={cash.estimatedDueCents} />
          </dd>
        </div>
        <div>
          <dt>Saídas de financiamento</dt>
          <dd>
            <MoneyValue cents={cash.financingDueCents} />
          </dd>
        </div>
        {cash.financingUnknownCount > 0 && (
          <div>
            <dt>Vencimentos com financiamento a revisar</dt>
            <dd>{cash.financingUnknownCount}</dd>
          </div>
        )}
        <div>
          <dt>Vencimentos sem valor conhecido</dt>
          <dd>{cash.unknownDueCount}</dd>
        </div>
        <div>
          <dt>Saldo simulado do mês</dt>
          <dd>
            {cash.netCents === null ? 'Não calculável' : <MoneyValue cents={cash.netCents} />}
          </dd>
        </div>
        <div>
          <dt>Renda confirmada</dt>
          <dd>
            <MoneyValue cents={confirmedIncomeCents} />
          </dd>
        </div>
        <div>
          <dt>Renda comprometida</dt>
          <dd>
            {cash.committedBasisPoints === null
              ? 'Não calculável'
              : hidden
                ? 'Valor oculto'
                : formatPercentage(cash.committedBasisPoints)}
          </dd>
        </div>
      </dl>
      <details className="disclosure">
        <summary>Premissas da projeção</summary>
        <ul className="grid list-disc gap-1 pl-5">
          <li>
            A simulação combina saldos registrados na data de referência, receitas previstas
            explicitamente para o mês e vencimentos conhecidos ou estimados. Exige cobertura
            completa dos saldos e vencimentos e ausência de movimentos com efeito incerto.
          </li>
          <li>
            As saídas de financiamento fazem parte das saídas do mês e ficam fora do consumo por
            categoria.
          </li>
          <li>
            O comprometimento inclui saídas conhecidas e estimadas e exige renda positiva confirmada
            na competência.
          </li>
        </ul>
      </details>
    </div>
  );
}
