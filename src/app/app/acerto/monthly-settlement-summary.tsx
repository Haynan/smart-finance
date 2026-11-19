'use client';

import { useContext } from 'react';
import { MoneyValue } from '@/components/financial-fields';
import { ContentPanel } from '@/components/page-layout';
import { HiddenValues } from '@/components/privacy';
import { PrivateLink } from '@/components/private-link';
import type { MonthlySettlement } from '@/domain/monthly-settlement';

export function SettlementAmount({ label, cents }: { label: string; cents: string | null }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        <MoneyValue cents={cents} />
      </dd>
    </div>
  );
}

export function MonthlySettlementSummary({
  data,
  names,
  shell,
}: {
  data: MonthlySettlement;
  names: [string, string];
  shell: string;
}) {
  const hidden = useContext(HiddenValues);
  const { confirmed, forecast, provisional, pending } = data;
  const firstCredit = BigInt(confirmed.endingCredit[0]);
  const receiver = firstCredit < 0n ? 1 : 0;
  const direction =
    firstCredit === 0n ? 'Saldo zerado' : `${names[1 - receiver]} reembolsa ${names[receiver]}`;
  const pendingItems = [
    {
      count: pending.unclassified,
      label: 'Movimentos sem classificação',
      href: '/app/lancamentos',
    },
    { count: pending.funding, label: 'Compras com origem pendente', href: '/app/compromissos' },
    { count: pending.differences, label: 'Diferenças a esclarecer', href: '/app/conciliacao' },
    { count: pending.reported, label: 'Informes aguardando conciliação', href: '/app/conciliacao' },
    {
      count: pending.reimbursements,
      label: 'Reembolsos aguardando revisão',
      href: '/app/acerto/reembolsos',
    },
  ].filter(({ count }) => count > 0);

  return (
    <>
      <ContentPanel title="Saldo confirmado">
        <p className="grid gap-1 font-semibold">
          {!hidden && <span className="break-words">{direction}</span>}
          <span className="financial-value">
            <MoneyValue cents={confirmed.endingCredit[receiver].replace(/^-/, '')} />
          </span>
        </p>
      </ContentPanel>
      <ContentPanel title="Composição por integrante">
        <ul className="summary-grid">
          {data.members.map((id, i) => (
            <li className="surface stack min-w-0" key={id} data-testid={`balance-${id}`}>
              <h3 className="break-words">{names[i]}</h3>
              <dl className="purchase-totals">
                <SettlementAmount label="Crédito confirmado" cents={confirmed.endingCredit[i]} />
                <SettlementAmount label="Saldo anterior" cents={data.previousCredit[i]} />
                <SettlementAmount
                  label="Saldo inicial lançado no mês"
                  cents={confirmed.opening[i]}
                />
                <SettlementAmount
                  label="Devido na base financiada"
                  cents={confirmed.responsibility[i]}
                />
                <SettlementAmount label="Pago na base financiada" cents={confirmed.paid[i]} />
                <SettlementAmount
                  label="Pago com recursos próprios"
                  cents={confirmed.contributions[i]}
                />
                <SettlementAmount label="Adiantamento líquido" cents={confirmed.advance[i]} />
                <SettlementAmount
                  label="Reembolso entre integrantes"
                  cents={confirmed.reimbursed[i]}
                />
              </dl>
              <dl className="purchase-totals border-t border-border pt-3">
                <SettlementAmount label="Crédito provisório" cents={provisional.credits[i]} />
              </dl>
            </li>
          ))}
        </ul>
      </ContentPanel>
      <div className="summary-grid">
        <ContentPanel
          title="Previsão"
          description="Cotas das obrigações em aberto nesta competência."
        >
          <div className="stack">
            <dl className="purchase-totals">
              {names.map((name, i) => (
                <SettlementAmount
                  key={`approved-${data.members[i]}`}
                  label={`Cota aprovada de ${name}`}
                  cents={forecast.approvedDue[i]}
                />
              ))}
              {names.map((name, i) => (
                <SettlementAmount
                  key={`projected-${data.members[i]}`}
                  label={`Cota projetada de ${name}`}
                  cents={forecast.projectedDue[i]}
                />
              ))}
              <SettlementAmount
                label="Dívida externa em aberto"
                cents={forecast.externalOpenCents}
              />
            </dl>
            <p>Saldo atual com terceiros, separado do acerto do casal.</p>
            {forecast.unknownCount > 0 && (
              <p>Obrigações sem valor ou rateio definido: {forecast.unknownCount}</p>
            )}
          </div>
        </ContentPanel>
        <ContentPanel title="Provisório" description="Créditos aguardando confirmação.">
          <p>Pagamentos provisórios: {provisional.count}</p>
        </ContentPanel>
      </div>
      <ContentPanel title="Pendências de acerto">
        {pendingItems.length === 0 &&
          [pending.cardCents, pending.bankCents, pending.reimbursementCents].every(
            (cents) => cents === '0',
          ) && <p>Nenhuma pendência identificada.</p>}
        {pendingItems.length > 0 && (
          <ul className="stack">
            {pendingItems.map(({ count, label, href }) => (
              <li key={label}>
                <PrivateLink className="action-link" href={`${href}?${shell}`}>
                  {label} ({count})
                </PrivateLink>
              </li>
            ))}
          </ul>
        )}
        {pending.cardCents !== '0' && (
          <dl className="purchase-totals">
            <SettlementAmount label="Saldo de fatura em revisão" cents={pending.cardCents} />
          </dl>
        )}
        {pending.bankCents !== '0' && (
          <div>
            <dl className="purchase-totals">
              <SettlementAmount label="Saldo bancário sem alocação" cents={pending.bankCents} />
            </dl>
            <PrivateLink className="action-link" href={`/app/conciliacao?${shell}`}>
              Ver conciliação
            </PrivateLink>
          </div>
        )}
        {pending.reimbursementCents !== '0' && (
          <div>
            <dl className="purchase-totals">
              <SettlementAmount
                label="Excedente de reembolso pendente"
                cents={pending.reimbursementCents}
              />
            </dl>
            <PrivateLink className="action-link" href={`/app/acerto/reembolsos?${shell}`}>
              Ver reembolsos
            </PrivateLink>
          </div>
        )}
      </ContentPanel>
    </>
  );
}
