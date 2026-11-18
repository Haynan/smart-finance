'use client';

import { useContext } from 'react';
import { MoneyValue } from '@/components/financial-fields';
import { HiddenValues } from '@/components/privacy';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type { RecurrenceRevisionPreview } from '@/domain/recurrences';
import { responsibilityStatusLabels } from './occurrences';

const blockReasons = {
  PERIOD_CLOSED: 'Competência fechada',
  PAST: 'Competência passada',
  LINKED: 'Compromisso com vínculo financeiro',
  INCOME_REQUIRED: 'Rateio sem base de renda suficiente',
};
const period = (value: string) => formatPeriod(value.slice(0, 7));

function variation(before: string, after: string) {
  const base = BigInt(before);
  const delta = BigInt(after) - base;
  const distance = delta < 0n ? -delta : delta;
  const points = (distance * 10000n + base / 2n) / base;
  return `${delta < 0n && points ? '−' : ''}${(points / 100n).toLocaleString('pt-BR')},${String(points % 100n).padStart(2, '0')}%`;
}

export function RevisionPreview({
  preview,
  names,
}: {
  preview: RecurrenceRevisionPreview;
  names: [string, string];
}) {
  const hidden = useContext(HiddenValues);
  const { payload, currentRegularCents, until, occurrences } = preview;
  return (
    <div className="stack">
      {payload.kind === 'AMOUNT' && (
        <>
          <p>
            Vigência desde {period(payload.period)}
            {until && ` até antes de ${period(until)}`}.
          </p>
          <p>O novo valor será usado em futuras ocorrências elegíveis.</p>
          {currentRegularCents && (
            <p>
              Valor regular anterior <MoneyValue cents={currentRegularCents} /> · Novo valor{' '}
              <MoneyValue cents={payload.cents} />
              {!hidden && <> · Variação de {variation(currentRegularCents, payload.cents)}</>}
            </p>
          )}
        </>
      )}
      {occurrences.length > 0 && (
        <ul aria-label="Efeito nas ocorrências" className="grid gap-3">
          {occurrences.map(({ id, period: rowPeriod, current, next, blockedBy }) => (
            <li key={id} className="grid gap-1 border-t pt-3">
              <strong>{period(rowPeriod)}</strong>
              {blockedBy && <p>{blockReasons[blockedBy] ?? 'Ocorrência preservada'}</p>}
              {next && (
                <>
                  {current.dueDate !== next.dueDate && (
                    <p>
                      Vencimento de {formatCivil(current.dueDate)} para {formatCivil(next.dueDate)}
                    </p>
                  )}
                  {current.cents !== next.cents && (
                    <p>
                      Valor de <MoneyValue cents={current.cents} /> para{' '}
                      <MoneyValue cents={next.cents} />
                    </p>
                  )}
                  <p>{responsibilityStatusLabels[next.responsibilityStatus]}</p>
                  {next.shares && (
                    <dl>
                      {next.shares.map((value, index) => (
                        <div key={index}>
                          <dt>{names[index]}</dt>
                          <dd>
                            {current.shares?.[index] !== undefined &&
                              current.shares[index] !== value && (
                                <>
                                  De <MoneyValue cents={current.shares[index]} /> para{' '}
                                </>
                              )}
                            <MoneyValue cents={value} />
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
