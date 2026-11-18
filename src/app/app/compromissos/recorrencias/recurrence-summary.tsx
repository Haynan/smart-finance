import { MoneyValue } from '@/components/financial-fields';
import { responsibilityLabels } from '@/components/purchase-summary';
import { formatCivil, formatPeriod } from '@/domain/dates/civil';
import type { RecurrenceInput } from '@/domain/recurrences';

type Option = { id: string; name: string };
export type RecurrenceCatalog = {
  categories: Option[];
  accounts: Option[];
  members: [Option, Option];
};
export const recurrenceKinds = { FIXED: 'Fixa', ADJUSTABLE: 'Reajustável', VARIABLE: 'Variável' };
export const recurrenceRoute = '/app/compromissos/recorrencias';
export const reviewMonths = Array.from({ length: 12 }, (_, index) =>
  new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' }).format(
    new Date(Date.UTC(2000, index, 1)),
  ),
);

type Mode = RecurrenceInput['responsibility']['mode'];
export function responsibilityLabel(mode: Mode, members: RecurrenceCatalog['members']) {
  if (mode === 'PERSONAL_A') return `Pessoal de ${members[0].name}`;
  if (mode === 'PERSONAL_B') return `Pessoal de ${members[1].name}`;
  return responsibilityLabels[mode];
}

export function RecurrenceSummary({
  value,
  catalog,
}: {
  value: RecurrenceInput;
  catalog: RecurrenceCatalog;
}) {
  const variable = value.kind === 'VARIABLE';
  const rule = value.responsibility;
  const category = catalog.categories.find(({ id }) => id === value.categoryId);
  const account = catalog.accounts.find(({ id }) => id === value.accountId);
  const payer = catalog.members.find(({ id }) => id === value.operationalPayerId);
  const owner = catalog.members.find(({ id }) => id === value.expenseOwnerId);
  return (
    <dl className="summary-grid break-words">
      <div>
        <dt>Tipo</dt>
        <dd>{recurrenceKinds[value.kind]}</dd>
      </div>
      <div>
        <dt>{variable ? 'Estimativa por ocorrência' : 'Valor regular'}</dt>
        <dd>
          {variable && value.estimatedCents === null ? (
            'Sem estimativa'
          ) : (
            <MoneyValue cents={variable ? value.estimatedCents : value.regularCents} />
          )}
        </dd>
      </div>
      <div>
        <dt>Categoria</dt>
        <dd>{category?.name ?? 'Indisponível'}</dd>
      </div>
      {value.beneficiary && (
        <div>
          <dt>Beneficiário</dt>
          <dd>{value.beneficiary}</dd>
        </div>
      )}
      <div>
        <dt>Conta ou cartão esperado</dt>
        <dd>{value.accountId ? (account?.name ?? 'Indisponível') : 'A definir'}</dd>
      </div>
      <div>
        <dt>Responsável operacional</dt>
        <dd>{payer?.name ?? 'Indisponível'}</dd>
      </div>
      <div>
        <dt>Titularidade do gasto</dt>
        <dd>{value.expenseOwnerId ? (owner?.name ?? 'Indisponível') : 'Do casal'}</dd>
      </div>
      <div>
        <dt>Rateio</dt>
        <dd>
          {responsibilityLabel(rule.mode, catalog.members)}
          {rule.mode === 'CUSTOM_PERCENT' &&
            rule.points.map((points, index) => (
              <p key={catalog.members[index].id}>
                {catalog.members[index].name} {points.padStart(3, '0').slice(0, -2)},
                {points.padStart(3, '0').slice(-2)}%
              </p>
            ))}
          {rule.mode === 'CUSTOM_AMOUNT' &&
            rule.amounts.map((cents, index) => (
              <p key={catalog.members[index].id}>
                {catalog.members[index].name}: <MoneyValue cents={cents} />
              </p>
            ))}
        </dd>
      </div>
      <div>
        <dt>Primeira competência</dt>
        <dd>{formatPeriod(value.firstPeriod.slice(0, 7))}</dd>
      </div>
      <div>
        <dt>Primeiro vencimento</dt>
        <dd>{formatCivil(value.firstDueDate)}</dd>
      </div>
      <div>
        <dt>Frequência</dt>
        <dd>
          {value.intervalMonths === 1
            ? 'Mensal'
            : value.intervalMonths === 12
              ? 'Anual'
              : `A cada ${value.intervalMonths} meses`}
        </dd>
      </div>
      {value.occurrenceCount !== null && (
        <div>
          <dt>Número de ocorrências</dt>
          <dd>{value.occurrenceCount}</dd>
        </div>
      )}
      {value.endPeriod && (
        <div>
          <dt>Última competência</dt>
          <dd>{formatPeriod(value.endPeriod.slice(0, 7))}</dd>
        </div>
      )}
      {value.reminderDays !== null && (
        <div>
          <dt>Lembrete</dt>
          <dd>{value.reminderDays === 0 ? 'No vencimento' : `${value.reminderDays} d antes`}</dd>
        </div>
      )}
      {value.kind === 'ADJUSTABLE' && (
        <div>
          <dt>Índice de reajuste</dt>
          <dd>{value.adjustmentIndex ?? 'A confirmar'}</dd>
        </div>
      )}
      {value.adjustmentIntervalMonths && (
        <div>
          <dt>Intervalo de reajuste</dt>
          <dd>{value.adjustmentIntervalMonths} meses</dd>
        </div>
      )}
      {value.adjustmentEvidence && (
        <div>
          <dt>Evidência contratual</dt>
          <dd>{value.adjustmentEvidence}</dd>
        </div>
      )}
      {value.reviewMonth !== null && (
        <div>
          <dt>Mês de revisão</dt>
          <dd>{reviewMonths[value.reviewMonth - 1]}</dd>
        </div>
      )}
      {value.reviewDate && (
        <div>
          <dt>Data de revisão</dt>
          <dd>{formatCivil(value.reviewDate)}</dd>
        </div>
      )}
    </dl>
  );
}
