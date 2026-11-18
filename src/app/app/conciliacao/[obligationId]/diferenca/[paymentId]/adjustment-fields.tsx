import { MoneyField } from '@/components/financial-fields';
import { Button } from '@/components/ui/button';
import { Icon } from '@/components/ui/icon';
import {
  adjustableSigns,
  adjustmentLabels,
  eligibleCost,
  type AdjustmentDraft,
} from './difference-draft';

export type Category = { id: string; name: string };
export type FieldError = { field: string; message: string };

function ErrorNote({ id, error }: { id: string; error?: string }) {
  return error ? (
    <p id={`${id}-error`} role="alert">
      {error}
    </p>
  ) : null;
}

export function AdjustmentFields({
  row,
  position,
  names,
  categories,
  issue,
  onChange,
  onRemove,
}: {
  row: AdjustmentDraft;
  position: number;
  names: [string, string];
  categories: Category[];
  issue: FieldError | null;
  onChange: (changes: Partial<AdjustmentDraft>) => void;
  onRemove: () => void;
}) {
  const field = `difference-adjustment-${row.id}`;
  const control = (name: string) => {
    const id = `${field}-${name}`;
    const error = issue?.field === id ? issue.message : undefined;
    return {
      id,
      error,
      props: { id, 'aria-invalid': !!error, 'aria-describedby': error ? `${id}-error` : undefined },
    };
  };
  const kind = control('kind');
  const sign = control('sign');
  const amount = control('amount');
  const policy = control('policy');
  const reason = control('reason');
  const custom = row.mode === 'CUSTOM_AMOUNT' || row.mode === 'CUSTOM_PERCENT';
  const shareLabel = row.mode === 'CUSTOM_AMOUNT' ? 'Valor' : 'Percentual';
  return (
    <fieldset className="form-fields min-w-0 border-b pb-4">
      <legend className="font-semibold">Ajuste {position}</legend>
      <div className="field">
        <label htmlFor={kind.id}>Tipo de ajuste</label>
        <select
          {...kind.props}
          value={row.kind}
          onChange={(event) =>
            onChange({
              kind: event.target.value as AdjustmentDraft['kind'],
              sign: '',
              avoidable: false,
            })
          }
        >
          <option value="">Selecione o tipo</option>
          {Object.entries(adjustmentLabels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <ErrorNote id={kind.id} error={kind.error} />
      </div>
      {adjustableSigns(row.kind) && (
        <div className="field">
          <label htmlFor={sign.id}>Efeito do ajuste</label>
          <select
            {...sign.props}
            value={row.sign}
            onChange={(event) => onChange({ sign: event.target.value as AdjustmentDraft['sign'] })}
          >
            <option value="">Selecione o efeito</option>
            <option value="increase">Acréscimo</option>
            <option value="decrease">Redução</option>
          </select>
          <ErrorNote id={sign.id} error={sign.error} />
        </div>
      )}
      <MoneyField
        id={amount.id}
        label="Valor do ajuste"
        value={row.amount}
        error={amount.error}
        onChange={(event) => onChange({ amount: event.target.value })}
      />
      <div className="field">
        <label htmlFor={policy.id}>Rateio do ajuste</label>
        <select
          {...policy.props}
          value={row.mode}
          onChange={(event) =>
            onChange({ mode: event.target.value as AdjustmentDraft['mode'], shares: ['', ''] })
          }
        >
          <option value="">Selecione o rateio</option>
          <option value="MATCH_REGULAR">Mesmo rateio do valor regular</option>
          <option value="HALF">Metade para cada integrante</option>
          <option value="INCOME_RATIO">Proporcional às rendas confirmadas</option>
          <option value="PERSONAL_A">Integral de {names[0]}</option>
          <option value="PERSONAL_B">Integral de {names[1]}</option>
          <option value="CUSTOM_PERCENT">Percentuais definidos</option>
          <option value="CUSTOM_AMOUNT">Valores definidos</option>
        </select>
        <ErrorNote id={policy.id} error={policy.error} />
      </div>
      {custom &&
        row.shares.map((share, index) => {
          const controlShare = control(`share-${index}`);
          const changeShare = (value: string) =>
            onChange({ shares: index === 0 ? [value, row.shares[1]] : [row.shares[0], value] });
          return row.mode === 'CUSTOM_AMOUNT' ? (
            <MoneyField
              key={controlShare.id}
              id={controlShare.id}
              label={`${shareLabel} de ${names[index]}`}
              value={share}
              error={controlShare.error}
              onChange={(event) => changeShare(event.target.value)}
            />
          ) : (
            <div className="field" key={controlShare.id}>
              <label htmlFor={controlShare.id}>
                {shareLabel} de {names[index]} (%)
              </label>
              <input
                {...controlShare.props}
                inputMode="decimal"
                maxLength={6}
                value={share}
                onChange={(event) => changeShare(event.target.value)}
              />
              <ErrorNote id={controlShare.id} error={controlShare.error} />
            </div>
          );
        })}
      {categories.length > 0 && (
        <div className="field">
          <label htmlFor={`${field}-category`}>Categoria do ajuste</label>
          <select
            id={`${field}-category`}
            value={row.categoryId}
            onChange={(event) => onChange({ categoryId: event.target.value })}
          >
            <option value="">Sem categoria específica</option>
            {categories.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </div>
      )}
      {eligibleCost(row.kind) && (
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="checkbox"
            checked={row.avoidable}
            onChange={(event) => onChange({ avoidable: event.target.checked })}
          />
          Considerar custo evitável
        </label>
      )}
      <div className="field">
        <label htmlFor={reason.id}>Justificativa do ajuste</label>
        <input
          {...reason.props}
          maxLength={500}
          value={row.reason}
          onChange={(event) => onChange({ reason: event.target.value })}
        />
        <ErrorNote id={reason.id} error={reason.error} />
      </div>
      <Button
        type="button"
        size="icon"
        className="justify-self-start"
        variant="outline"
        aria-label={`Remover ajuste ${position}`}
        title={`Remover ajuste ${position}`}
        onClick={onRemove}
      >
        <Icon name="x" />
      </Button>
    </fieldset>
  );
}
